import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

type Credentials = { APPLE_ID: string; APPLE_TEAM_ID: string; APPLE_APP_SPECIFIC_PASSWORD: string };
type Run = (file: string, args: string[], input?: string) => string;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function credentials(input: Record<string, string | undefined>): Credentials {
  const required = (name: string) => {
    const value = input[name]?.trim();
    if (!value || /[\r\n\0]/.test(value)) throw Error('请检查 .env 中的 ' + name);
    return value;
  };
  const team = required('APPLE_TEAM_ID');
  if (!/^[A-Z0-9]{10}$/.test(team)) throw Error('APPLE_TEAM_ID 格式无效');
  return {
    APPLE_TEAM_ID: team,
    APPLE_ID: required('APPLE_ID'),
    APPLE_APP_SPECIFIC_PASSWORD: required('APPLE_APP_SPECIFIC_PASSWORD'),
  };
}

export function developerIdentity(list: string, team: string, preferred?: string) {
  const matches = new Set<string>();
  for (const line of list.split('\n')) {
    const hit = line.match(
      /^\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"Developer ID Application: .+ \(([A-Z0-9]{10})\)"\s*$/,
    );
    if (hit && hit[2] === team && (!preferred || preferred.toUpperCase() === hit[1].toUpperCase()))
      matches.add(hit[1]);
  }
  if (!matches.size) throw Error('钥匙串中没有匹配团队的有效 Developer ID Application 证书和私钥');
  if (matches.size > 1)
    throw Error(
      '有多个 Developer ID Application 证书，请在 .env 中用 APPLE_SIGNING_IDENTITY 指定 SHA-1 指纹',
    );
  return [...matches][0];
}

// Never forward notarytool output or child_process exceptions containing credentials.
const execute: Run = (file, args, input) => {
  const options = {
    input,
    // notarytool prefers /dev/tty to stdin if the caller has a controlling terminal.
    detached: input !== undefined,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 35 * 60_000,
  } as const;
  const result = spawnSync(file, args, options);
  if (result.status !== 0) {
    const reason = /HTTP status code: 401|Invalid credentials/i.test(result.stderr || '')
      ? '，请检查 Apple 公证凭据'
      : '';
    throw Error(
      (file === '/usr/bin/xcrun' ? args.slice(0, 2).join(' ') : file) + ' 执行失败' + reason,
    );
  }
  return result.stdout;
};

function notary(action: string[], auth: Credentials, run: Run) {
  const output = run(
    '/usr/bin/xcrun',
    [
      'notarytool',
      ...action,
      '--apple-id',
      auth.APPLE_ID,
      '--team-id',
      auth.APPLE_TEAM_ID,
      '--output-format',
      'json',
    ],
    auth.APPLE_APP_SPECIFIC_PASSWORD + '\n',
  );
  try {
    return JSON.parse(output) as { id?: string; status?: string };
  } catch {
    throw Error('无法解析 Apple 公证结果');
  }
}

export function submit(dmg: string, auth: Credentials, run = execute) {
  const result = notary(['submit', dmg, '--no-wait'], auth, run);
  if (!result?.id || !uuid.test(result.id)) throw Error('未取得有效的 Apple 公证提交编号');
  return result.id;
}

export function finish(dmg: string, id: string, auth: Credentials, run = execute) {
  const result = notary(['wait', id, '--timeout', '30m'], auth, run);
  if (result?.id !== id || result.status !== 'Accepted')
    throw Error('Apple 尚未批准此次公证，请核对提交状态');
  run('/usr/bin/xcrun', ['stapler', 'staple', dmg]);
  run('/usr/bin/xcrun', ['stapler', 'validate', dmg]);
  run('/usr/bin/hdiutil', ['verify', dmg]);
  run('/usr/sbin/spctl', [
    '--assess',
    '--type',
    'open',
    '--context',
    'context:primary-signature',
    dmg,
  ]);
}

function main() {
  if (process.platform !== 'darwin') throw Error('DMG 公证需要 macOS');
  const config = {
    ...(existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {}),
    ...process.env,
  };
  const auth = credentials(config);
  const output = resolve('release-notarized');
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const name = 'session-to-bot-' + version + '-darwin-' + process.arch + '.dmg';
  let id = process.argv[3];
  if (process.argv.length > 2) {
    if (process.argv.length !== 4 || process.argv[2] !== '--resume' || !uuid.test(id))
      throw Error('恢复命令为 pnpm run dist:mac:notarized --resume <提交编号>');
  } else {
    const identity = developerIdentity(
      execute('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning']),
      auth.APPLE_TEAM_ID,
      config.APPLE_SIGNING_IDENTITY,
    );
    for (const tool of ['notarytool', 'stapler']) execute('/usr/bin/xcrun', ['--find', tool]);
    mkdirSync(output, { recursive: true });
    const stage = mkdtempSync(join(output, '.build-'));
    const pnpm = process.env.npm_execpath;
    if (!pnpm) throw Error('请通过 pnpm run dist:mac:notarized 执行');
    const args = ['run', 'package', '--mac', '--developer-id'];
    const script = /\.[cm]?js$/.test(pnpm);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      STB_MAC_STAGE: stage,
      STB_MAC_SIGNING_IDENTITY: identity,
    };
    for (const key of Object.keys(auth)) delete env[key];
    const build = spawnSync(script ? process.execPath : pnpm, script ? [pnpm, ...args] : args, {
      env,
      stdio: 'inherit',
    });
    if (build.status !== 0) {
      rmSync(stage, { recursive: true, force: true });
      throw Error('构建或签名失败，未提交 Apple 公证');
    }
    console.log('正在提交已签名的 DMG 给 Apple…');
    id = submit(join(stage, name), auth);
    console.log('Apple 公证提交编号 ' + id);
    renameSync(stage, join(output, id));
  }
  const dir = join(output, id);
  const dmg = join(dir, name);
  if (!existsSync(dmg)) throw Error('找不到当前版本的待公证 DMG');
  console.log('等待 Apple 公证。中断后可运行 pnpm run dist:mac:notarized --resume ' + id);
  finish(dmg, id, auth);
  const digest = createHash('sha256').update(readFileSync(dmg)).digest('hex');
  writeFileSync(dmg + '.sha256', digest + '  ' + name + '\n');
  const target = join(output, name);
  renameSync(dmg, target);
  renameSync(dmg + '.sha256', target + '.sha256');
  rmdirSync(dir);
  console.log('公证及验证通过 ' + target + '\nSHA-256 ' + digest);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : '公证失败');
    process.exitCode = 1;
  }
}
