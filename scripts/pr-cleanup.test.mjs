import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { verifiedMerge } from './pr-cleanup.mjs';

const branch = 'codex/14-cleanup';
function evidence(sha, merged) {
  const repo = { full_name: 'baiyea/session-to-bot' };
  const pass = { head_sha: merged, status: 'completed', conclusion: 'success' };
  return [
    {
      number: 15,
      head: { repo, ref: branch, sha },
      base: { repo, ref: 'main' },
      state: 'closed',
      merged: true,
      merge_commit_sha: merged,
    },
    { total_count: 1, workflow_runs: [{ id: 42, head_branch: 'main', event: 'push', ...pass }] },
    {
      total_count: 2,
      jobs: ['check (windows-latest)', 'check (macos-15)'].map(name => ({ name, ...pass })),
    },
    [],
  ];
}

it.each([
  ['fork', ([p]) => (p.head.repo = { full_name: 'fork/session-to-bot' })],
  ['unmerged', ([p]) => (p.merged = false)],
  ['other branch', ([p]) => (p.head.ref = 'codex/14-other')],
  ['other target', ([p]) => (p.base.ref = 'develop')],
  ['changed PR head', ([p]) => (p.head.sha = p.merge_commit_sha)],
  ['manual run', ([, r]) => (r.workflow_runs[0].event = 'workflow_dispatch')],
  ['wrong run SHA', ([p, r]) => (r.workflow_runs[0].head_sha = p.head.sha)],
  ['pending CI', ([, r]) => (r.workflow_runs[0].status = 'queued')],
  ['skipped job', ([, , j]) => (j.jobs[0].conclusion = 'skipped')],
  ['failed job', ([, , j]) => (j.jobs[1].conclusion = 'failure')],
  ['missing platform', ([, , j]) => (j.jobs[1].name = 'other')],
  ['remote branch remains', ([, , , refs]) => refs.push({ ref: 'refs/heads/' + branch })],
])('rejects %s', async (_, change) => {
  const sha = '1'.repeat(40);
  const data = evidence(sha, '2'.repeat(40));
  change(data);
  await expect(verifiedMerge({ pr: '15', branch, sha }, () => data.shift())).rejects.toThrow();
});

function sandbox(run) {
  const cwd = mkdtempSync(join(tmpdir(), 'stb-cleanup-'));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^(GIT_|GH_TOKEN|GITHUB_TOKEN|NODE_OPTIONS)/i.test(k),
    ),
  );
  env.GIT_CONFIG_GLOBAL = join(cwd, 'no-global-config');
  env.GIT_CONFIG_NOSYSTEM = '1';
  const exec = (exe, ...args) =>
    execFileSync(exe, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const git = (...args) => exec('git', ...args);
  const cli = (...args) => exec(process.execPath, 'scripts/pr-cleanup.mjs', ...args);
  const put = (path, data) => writeFileSync(join(cwd, path), data);
  try {
    git('init', '-b', 'main');
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'test@example.invalid');
    git('remote', 'add', 'origin', 'https://github.com/baiyea/session-to-bot.git');
    mkdirSync(join(cwd, 'scripts'));
    copyFileSync('scripts/pr-cleanup.mjs', join(cwd, 'scripts/pr-cleanup.mjs'));
    const hook = join(cwd, '.git/hooks/post-merge');
    copyFileSync('.husky/post-merge', hook);
    chmodSync(hook, 0o755);
    put(
      '.git/mock.mjs',
      [
        "import {readFileSync} from 'node:fs'",
        "const data = JSON.parse(readFileSync('.git/evidence'))",
        'globalThis.fetch = async () => data.length ? Response.json(data.shift()) : new Response(null,{status:403})',
      ].join('\n'),
    );
    put(
      'package.json',
      JSON.stringify({
        scripts: { test: "node -e \"if(require('fs').existsSync('.git/fail'))process.exit(1)\"" },
      }),
    );
    git('add', 'scripts', 'package.json');
    git('commit', '-m', 'base');
    const base = git('rev-parse', 'main');
    git('switch', '-c', branch);
    put('change', 'task');
    git('add', 'change');
    git('commit', '-m', 'task');
    const sha = git('rev-parse', 'HEAD');
    git('config', 'branch.' + branch + '.remote', 'origin');
    git('config', 'branch.' + branch + '.merge', 'refs/heads/' + branch);
    git('switch', 'main');
    const merged = git('commit-tree', sha + '^{tree}', '-p', base, '-m', 'squash');
    git('update-ref', 'refs/remotes/origin/main', merged);
    env.NODE_OPTIONS = '--import=' + pathToFileURL(join(cwd, '.git/mock.mjs')).href;
    const api = data => put('.git/evidence', JSON.stringify(data));
    api(evidence(sha, merged));
    const register = () => cli('register', '15', branch, sha);
    run({ git, cli, put, cwd, base, merged, sha, register, api });
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}

function openPR({ git, sha, base, api }) {
  const [p] = evidence(sha, null);
  Object.assign(p, { merged: false, state: 'open', draft: false });
  const ref = { ref: 'refs/heads/' + branch, object: { type: 'commit', sha } };
  git('update-ref', 'refs/remotes/origin/main', base);
  git('update-ref', 'refs/remotes/origin/' + branch, sha);
  git('switch', branch);
  api([p, ref, p, ref]);
  return [p, ref];
}

it('hands off an open PR, restores its tracking branch, then hands off again', () => {
  sandbox(s => {
    openPR(s);
    const { cli, git, sha } = s;
    git('branch', 'codex/feishu-channel', 'main');
    const release = () => {
      cli('handoff', '15');
      expect(git('branch', '--show-current')).toBe('main');
      expect(git('branch', '--list', branch)).toBe('');
      expect(git('rev-parse', 'origin/' + branch)).toBe(sha);
      expect(git('config', '--local', '--list')).not.toContain('branch.' + branch);
      expect(git('rev-parse', 'codex/feishu-channel')).toBe(s.base);
    };
    release();
    cli('resume', '15');
    expect(git('rev-parse', 'HEAD')).toBe(sha);
    expect(git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/' + branch);
    release();
  });
}, 60000);

it('keeps local work when tests or remote checks fail, and never overwrites on resume', () => {
  sandbox(s => {
    const [p, ref] = openPR(s);
    const { git, cli, api, put, sha, cwd, base } = s;
    const refuse = () => {
      expect(() => cli('handoff', '15')).toThrow();
      expect(git('rev-parse', branch)).toBe(sha);
    };
    s.register();
    refuse();
    cli('cancel', '15');
    put('untracked', 'keep');
    refuse();
    rmSync(join(cwd, 'untracked'));
    git('update-ref', 'refs/remotes/origin/' + branch, base);
    refuse();
    git('update-ref', 'refs/remotes/origin/' + branch, sha);
    put('.git/fail', '');
    refuse();
    rmSync(join(cwd, '.git/fail'));
    for (const data of [
      [],
      [{ ...p, draft: true }, ref],
      [{ ...p, state: 'closed' }, ref],
      [p, { ...ref, object: { type: 'commit', sha: base } }],
    ]) {
      api(data);
      refuse();
    }
    api([p, ref, { ...p, draft: true }, ref]);
    refuse();
    expect(git('branch', '--show-current')).toBe('main');
    expect(() => cli('resume', '15')).toThrow(/禁止覆盖/);
    expect(git('rev-parse', branch)).toBe(sha);
  });
}, 60000);

it('cleans only registered branches during a real fast-forward and consumes the authorization', () => {
  sandbox(({ git, cli, sha, register }) => {
    for (const name of ['main', 'codex/feishu-channel', 'codex/weixin-channel']) {
      expect(() => cli('register', '15', name, sha)).toThrow();
    }
    register();
    register();
    expect(() => cli('register', '16', branch, sha)).toThrow();
    cli('cancel', '15');
    expect(git('rev-parse', branch)).toBe(sha);
    expect(cli('retry')).toContain('没有已登记任务');
    git('branch', 'codex/16-keep', 'main');
    register();
    git('merge', '--ff-only', 'origin/main');
    expect(git('branch', '--list', branch)).toBe('');
    expect(git('branch', '--list', 'codex/16-keep')).toBe('codex/16-keep');
    expect(git('config', '--local', '--list')).not.toContain('branch.' + branch);
    expect(cli('retry')).toContain('没有已登记任务');
  });
}, 60000);

it('retains the branch after failed evidence, local changes or dependencies and permits a safe retry', () => {
  sandbox(({ git, cli, put, cwd, base, merged, sha, register, api }) => {
    register();
    api([]); // Simulate a rate limit during the hook. The merge still succeeds.
    git('merge', '--ff-only', 'origin/main');
    expect(git('rev-parse', branch)).toBe(sha);
    const refused = () => expect(() => cli('retry')).toThrow();
    api(evidence(sha, base)); // Reachable, but different tree.
    refused();
    api(evidence(sha, sha)); // Same tree, but outside main history.
    refused();
    api(evidence(sha, merged));
    put('untracked', 'keep');
    refused();
    rmSync(join(cwd, 'untracked'));
    git('branch', 'dependent', sha);
    refused();
    git('branch', '-D', 'dependent');
    git('worktree', 'add', '.git/busy', branch);
    refused();
    git('worktree', 'remove', '.git/busy');
    git('update-ref', 'refs/heads/' + branch, merged, sha);
    refused();
    git('update-ref', 'refs/heads/' + branch, sha, merged);
    expect(cli()).toContain('可删除');
    expect(git('rev-parse', branch)).toBe(sha);
    git('config', 'branch.' + branch + '.description', 'retain');
    cli('retry');
    expect(git('branch', '--list', branch)).toBe('');
    expect(git('config', 'branch.' + branch + '.description')).toBe('retain');
  });
}, 60000);
