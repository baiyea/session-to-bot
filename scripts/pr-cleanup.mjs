import { execFileSync, execSync } from 'node:child_process';
import { resolve } from 'node:path';

const repo = 'baiyea/session-to-bot';
const prefix = 'refs/session-to-bot/cleanup/';
const main = 'refs/heads/main';
const upstream = 'refs/remotes/origin/main';
const fullSHA = /^[0-9a-f]{40}$/;

function check(ok, reason) {
  if (!ok) throw new Error(reason);
}

function git(args, input) {
  try {
    return execFileSync('git', ['--no-replace-objects', ...args], {
      input,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trimEnd();
  } catch {
    throw new Error('无法核实或执行 git ' + args[0]);
  }
}

function commit(ref) {
  return git(['rev-parse', '--verify', ref + '^{commit}']);
}

function task(pr, branch, sha) {
  check(/^[1-9]\d*$/.test(pr) && Number.isSafeInteger(Number(pr)), '需要 PR 编号');
  check(/^codex\/[1-9]\d*-[a-z0-9][a-z0-9-]*$/.test(branch), '仅支持 codex/编号-主题 任务分支');
  check(fullSHA.test(sha), '需要已审查的完整 SHA');
  return { pr, branch, sha, ref: 'refs/heads/' + branch, record: prefix + pr + '/' + branch };
}

function registrations() {
  const data = git(['for-each-ref', '--format=%(refname) %(objectname) %(symref)', prefix]);
  if (!data) return [];
  return data.split('\n').map(line => {
    const [key, sha, symref] = line.trim().slice(prefix.length).split(' ');
    check(!symref, '登记不能使用符号引用');
    const [pr, ...name] = key.split('/');
    return task(pr, name.join('/'), sha);
  });
}

function repository() {
  check(
    resolve(git(['rev-parse', '--git-dir'])) === resolve(git(['rev-parse', '--git-common-dir'])),
    '请在主工作区运行',
  );
  const url = git(['remote', 'get-url', '--all', 'origin']).replace(/\.git$/, '');
  check(
    ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/'].some(
      host => url === host + repo,
    ),
    'origin 不是指定仓库',
  );
}

function workspace(expected) {
  repository();
  const tip = commit(main);
  check(git(['symbolic-ref', 'HEAD']) === expected, '当前分支必须是 ' + expected);
  check(tip === commit(upstream), '请先同步 main');
  check(!git(['status', '--porcelain', '-uall']), '主工作区有未提交或未跟踪文件');
  return tip;
}

function ready({ ref, sha }, proof, expected = main) {
  const tip = workspace(expected);
  const worktrees = git(['worktree', 'list', '--porcelain', '-z']).split('\0');
  check(
    worktrees.filter(x => x === 'branch ' + ref).length === Number(expected === ref) &&
      !worktrees.includes('detached'),
    '任务分支被占用或有工作区处于分离状态',
  );
  check(commit(ref) === sha && commit(proof) === sha, '任务提交或核验引用已变化');
  check(!git(['for-each-ref', '--format=%(symref)', ref, proof]).trim(), '不能使用符号引用');
  check(
    git(['for-each-ref', '--contains=' + sha, '--format=%(refname)', 'refs/heads']) === ref &&
      !git(['for-each-ref', '--format=%(upstream)', 'refs/heads']).split('\n').includes(ref),
    '其他本地分支依赖此任务',
  );
  return tip;
}

async function api(path) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const headers = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch('https://api.github.com/repos/' + repo + '/' + path, {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  }).catch(() => {
    throw new Error('GitHub 连接失败');
  });
  check(response.ok, 'GitHub HTTP ' + response.status);
  return response.json().catch(() => {
    throw new Error('GitHub 响应无效');
  });
}

export async function verifiedMerge({ pr, branch, sha }, read = api) {
  const p = await read('pulls/' + pr);
  const merged = p.merge_commit_sha;
  check(
    p.number === Number(pr) &&
      p.merged === true &&
      p.state === 'closed' &&
      p.base?.repo?.full_name === repo &&
      p.base.ref === 'main' &&
      p.head?.repo?.full_name === repo &&
      p.head.ref === branch &&
      p.head.sha === sha &&
      fullSHA.test(merged),
    'PR 未合并或仓库、分支、SHA 不符',
  );
  const result = await read(
    'actions/workflows/check.yml/runs?event=push&branch=main&head_sha=' + merged,
  );
  const [run] = result.workflow_runs;
  check(
    result.total_count === 1 &&
      run?.head_sha === merged &&
      run.event === 'push' &&
      run.head_branch === 'main' &&
      Number.isSafeInteger(run.id) &&
      run.status === 'completed' &&
      run.conclusion === 'success',
    '合并提交对应的 main 自动检查未通过或运行不唯一',
  );
  const { jobs, total_count } = await read('actions/runs/' + run.id + '/jobs?filter=latest');
  check(
    jobs.length === total_count &&
      ['check (windows-latest)', 'check (macos-15)'].every(name => {
        const matches = jobs.filter(j => j.name === name);
        return (
          matches.length === 1 &&
          matches[0].status === 'completed' &&
          matches[0].conclusion === 'success' &&
          matches[0].head_sha === merged
        );
      }),
    '双平台检查缺失、跳过或未通过',
  );
  // Require a successful empty response. A 404 can also mean inaccessible.
  const refs = await read('git/matching-refs/heads/' + branch);
  check(Array.isArray(refs) && refs.length === 0, '远端仍有匹配的任务分支');
  return merged;
}

async function clean(t, preview) {
  const tip = ready(t, t.record);
  const merged = await verifiedMerge(t);
  git(['merge-base', '--is-ancestor', merged, tip]);
  check(
    git(['rev-parse', merged + '^{tree}']) === git(['rev-parse', t.sha + '^{tree}']),
    '合并提交与任务内容不同',
  );
  check(ready(t, t.record) === tip, '核验期间主分支已变化');
  if (preview) return '可删除，预览未作修改';
  removeLocal(t, tip, ['delete ' + t.record + ' ' + t.sha]);
  return '已删除本地分支和登记';
}

function removeLocal(t, tip, checks) {
  // Check the expected refs and delete in one transaction. Never follow a symbolic ref.
  git(
    ['update-ref', '--no-deref', '--stdin'],
    [
      'verify ' + main + ' ' + tip,
      'verify ' + upstream + ' ' + tip,
      ...checks,
      'delete ' + t.ref + ' ' + t.sha,
      '',
    ].join('\n'),
  );
  // update-ref leaves upstream configuration behind. Only clear ordinary push -u settings.
  try {
    const section = 'branch.' + t.branch;
    const keys = git(['config', '--local', '--name-only', '--list'])
      .split('\n')
      .filter(k => k.startsWith(section + '.'));
    if (
      keys.length === 2 &&
      keys.includes(section + '.merge') &&
      keys.includes(section + '.remote') &&
      git(['config', '--local', section + '.merge']) === t.ref &&
      git(['config', '--local', section + '.remote']) === 'origin' &&
      !git(['for-each-ref', '--format=%(refname)', t.ref])
    ) {
      git(['config', '--local', '--fixed-value', '--unset', section + '.merge', t.ref]);
      git(['config', '--local', '--fixed-value', '--unset', section + '.remote', 'origin']);
    } else if (keys.length) {
      console.warn('保留自定义分支配置');
    }
  } catch {
    console.warn('分支已删除，请核对残留的本地跟踪配置');
  }
}

async function openTask(pr) {
  check(/^[1-9]\d*$/.test(pr), '需要 PR 编号');
  const p = await api('pulls/' + pr);
  check(
    p.number === Number(pr) &&
      p.state === 'open' &&
      p.merged === false &&
      p.base?.repo?.full_name === repo &&
      p.base.ref === 'main' &&
      p.head?.repo?.full_name === repo,
    '需要本仓库中目标为 main 的开放 PR',
  );
  const t = task(pr, p.head.ref, p.head.sha);
  const remote = await api('git/ref/heads/' + t.branch);
  check(
    remote.ref === t.ref && remote.object?.type === 'commit' && remote.object.sha === t.sha,
    '远端分支与 PR 提交不一致',
  );
  return { ...t, draft: p.draft, tracking: 'refs/remotes/origin/' + t.branch };
}

function unregistered(t) {
  check(
    !registrations().some(x => x.pr === t.pr || x.branch === t.branch),
    '已有合并后清理登记，保留本地分支',
  );
}

async function handoff(pr) {
  const t = await openTask(pr);
  check(t.draft === false, '草稿 PR 保留本地分支');
  unregistered(t);
  const tip = ready(t, t.tracking, t.ref);
  check(
    git(['rev-parse', '--symbolic-full-name', '@{upstream}']) === t.tracking,
    '请先推送到 origin 同名分支并设置跟踪',
  );
  // A successful push is not evidence that the local test hook ran.
  execSync('pnpm test', { stdio: 'inherit' });
  check(ready(t, t.tracking, t.ref) === tip, '测试期间主分支已变化');
  git(['switch', '--no-overwrite-ignore', 'main']);
  const latest = await openTask(pr);
  check(latest.draft === false && latest.ref === t.ref && latest.sha === t.sha, 'PR 已变化');
  unregistered(t);
  check(ready(t, t.tracking) === tip, '核验期间主分支已变化');
  removeLocal(t, tip, ['verify ' + t.tracking + ' ' + t.sha, 'verify ' + t.record]);
  console.log('#' + pr, t.branch, t.sha, '已删除本地分支，远端保留。恢复用 resume', pr);
}

async function resume(pr) {
  workspace(main);
  const t = await openTask(pr);
  unregistered(t);
  check(!git(['for-each-ref', '--format=%(refname)', t.ref]), '已有本地分支，禁止覆盖');
  check(!git(['for-each-ref', '--format=%(symref)', t.tracking]), '不能使用符号引用');
  if (git(['for-each-ref', '--format=%(objectname)', t.tracking]) !== t.sha) {
    git(['fetch', '--no-tags', '--no-prune', '--refmap=', 'origin', t.ref + ':' + t.tracking]);
  }
  workspace(main);
  check(commit(t.tracking) === t.sha, '远端在恢复期间已变化');
  git(['switch', '--no-overwrite-ignore', '-c', t.branch, '--track', t.tracking]);
  check(commit('HEAD') === t.sha, '恢复后 SHA 不符，请先核对');
  console.log('#' + pr, t.branch, t.sha, '已恢复，继续更新原 PR');
}

async function run([mode = 'preview', ...args]) {
  if (['handoff', 'resume'].includes(mode) && args.length === 1) {
    repository();
    return mode === 'handoff' ? handoff(args[0]) : resume(args[0]);
  }
  const tasks = registrations();
  if (mode === 'register' && args.length === 3) {
    repository();
    const t = task(...args);
    check(commit(t.ref) === t.sha, '本地分支与已审查 SHA 不一致');
    const existing = tasks.find(x => x.pr === t.pr || x.branch === t.branch);
    if (existing) {
      check(existing.record === t.record && existing.sha === t.sha, '登记冲突，请先撤销原授权');
    } else {
      git(['update-ref', '--no-deref', '--stdin'], 'create ' + t.record + ' ' + t.sha + '\n');
    }
    console.log('已登记', t.pr, t.branch, t.sha);
    return;
  }
  if (mode === 'cancel' && args.length === 1) {
    check(/^[1-9]\d*$/.test(args[0]), '需要 PR 编号');
    for (const t of tasks.filter(x => x.pr === args[0])) {
      git(['update-ref', '--no-deref', '-d', t.record, t.sha]);
    }
    console.log('#' + args[0], '无待执行授权，保留本地分支');
    return;
  }
  check(
    ['hook', 'retry', 'preview'].includes(mode) && !args.length,
    '用法：handoff <PR> | resume <PR> | register <PR> <分支> <SHA> | cancel <PR> | preview | retry',
  );
  if (!tasks.length) {
    if (mode !== 'hook') console.log('没有已登记任务');
    return;
  }
  if (mode === 'hook') {
    check(commit('ORIG_HEAD') !== commit(main), 'main 未快进');
    git(['merge-base', '--is-ancestor', 'ORIG_HEAD', main]);
  }
  for (const t of tasks) {
    const label = '#' + t.pr + ' ' + t.branch + ' ' + t.sha;
    try {
      check(!tasks.some(x => x !== t && (x.branch === t.branch || x.pr === t.pr)), '登记冲突');
      console.log(label, await clean(t, mode === 'preview'));
    } catch (e) {
      console.error(label, '保留。' + e.message);
      process.exitCode = 1;
    }
  }
}

if (import.meta.main)
  run(process.argv.slice(2)).catch(e => {
    console.error(e.message);
    process.exitCode = 1;
  });
