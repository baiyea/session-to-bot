import { execFile } from 'node:child_process';
import { lstat, open, readFile, realpath, type Stats } from '../../lib/fs.js';
import { homedir } from 'node:os';
import {
  isPosixSubPath,
  joinNative,
  joinPosix,
  nativePath,
  posixName,
  posixParent,
  posixPath,
  type NativePath,
  type PosixPath,
} from '../../lib/path.js';
import { promisify } from 'node:util';
import type { DesktopQueueReadiness, SessionRef } from '../../core/contracts.js';
import { macDesktopCodex } from './executable.js';

const exec = promisify(execFile);
const desktop = '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
export const desktopQueueProfile = 'stb-desktop-shared';

export function desktopQueuePolicy(cwd: PosixPath) {
  return [
    'allowed_approval_policies = ["never"]',
    `default_permissions = "${desktopQueueProfile}"`,
    'allowed_web_search_modes = []',
    'allow_managed_hooks_only = true',
    'allow_browser_and_computer_use = false',
    'allow_remote_control = false',
    '',
    '[allowed_permission_profiles]',
    `${desktopQueueProfile} = true`,
    '',
    `[permissions.${desktopQueueProfile}.filesystem]`,
    '":root" = "deny"',
    '":minimal" = "read"',
    '":tmpdir" = "deny"',
    '":slash_tmp" = "deny"',
    `${JSON.stringify(cwd)} = "read"`,
    '',
    `[permissions.${desktopQueueProfile}.network]`,
    'enabled = false',
    '',
    '[features]',
    'plugins = false',
    'memories = false',
    '',
    '[mcp_servers]',
    '',
  ].join('\n');
}

type PolicyEvidence = {
  policyModifiedAt: number;
  desktopStartedAt: number;
  writerStartedAt: number;
};

export function assessDesktopReadiness({
  policyModifiedAt,
  desktopStartedAt,
  writerStartedAt,
}: PolicyEvidence): DesktopQueueReadiness {
  return policyModifiedAt > 0 &&
    desktopStartedAt > policyModifiedAt &&
    writerStartedAt >= desktopStartedAt
    ? 'ready'
    : 'policy_unverified';
}

type RolloutEvent = {
  type: string;
  timestamp: string;
  payload: {
    type?: string;
    turn_id?: string;
    cwd?: string;
    approval_policy?: string;
    sandbox_policy?: { type: string };
    permission_profile?: {
      type: string;
      network: string;
      file_system?: {
        type: string;
        entries?: Array<{
          path: { type: string; path?: string; value?: { kind: string } };
          access: string;
        }>;
      };
    };
  };
};

export function verifyTurnPolicy(
  event: RolloutEvent | undefined,
  cwd: PosixPath,
  codexHome: PosixPath,
) {
  const state = event?.payload;
  const policy = state?.permission_profile;
  const entries = policy?.file_system?.entries;
  if (
    state?.cwd !== cwd ||
    state.approval_policy !== 'never' ||
    state.sandbox_policy?.type !== 'read-only' ||
    policy?.type !== 'managed' ||
    policy.network !== 'restricted' ||
    policy.file_system?.type !== 'restricted' ||
    !entries
  )
    return false;
  const expected = new Set([
    'special:root:deny',
    'special:minimal:read',
    'special:slash_tmp:deny',
    'special:tmpdir:deny',
    'path:' + cwd + ':read',
  ]);
  const launcherRoot = joinPosix(codexHome, 'tmp', 'arg0-macos');
  return (
    entries.every(({ path, access }) => {
      const key =
        path.type === 'special' ? path.value?.kind : path.type === 'path' ? path.path : undefined;
      if (key && expected.delete(path.type + ':' + key + ':' + access)) return true;
      // Codex keeps a generated launcher directory readable under the managed profile.
      if (access !== 'read' || path.type !== 'path' || !key) return false;
      const launcher = parsePolicyPath(key);
      return (
        !!launcher &&
        posixParent(launcher) === launcherRoot &&
        /^codex-arg0.+$/.test(posixName(launcher))
      );
    }) && expected.size === 0
  );
}

function parsePolicyPath(value: string) {
  try {
    return posixPath(value);
  } catch {
    return undefined;
  }
}

function isRollout(value: string, sessions: PosixPath, session: SessionRef) {
  const path = parsePolicyPath(value);
  return (
    !!path &&
    isPosixSubPath(sessions, path) &&
    posixName(path).endsWith(session.sessionId + '.jsonl')
  );
}

async function readDesktopRollout(path: NativePath) {
  if ((await realpath(path)) !== path) return [];
  const handle = await open(path, 'r');
  try {
    const { size, uid } = await handle.stat();
    if (uid !== process.getuid?.()) return [];
    const buffer = Buffer.alloc(Math.min(size, 2 * 1024 * 1024));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, size - buffer.length);
    const lines = buffer.subarray(0, bytesRead).toString().split('\n');
    if (size > buffer.length) lines.shift();
    lines.pop();
    return lines.flatMap(line => {
      try {
        return [JSON.parse(line) as RolloutEvent];
      } catch {
        return [];
      }
    });
  } finally {
    await handle.close();
  }
}

// shortcut: one exact macOS policy and the verified Desktop build, extend after platform-specific permission tests.
export async function checkDesktopReadiness(
  session: SessionRef,
  signal: AbortSignal,
  executable = macDesktopCodex,
  turnId?: string,
): Promise<DesktopQueueReadiness> {
  if (process.platform !== 'darwin' || executable !== macDesktopCodex) return 'unsupported';
  if (signal.aborted || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(session.sessionId))
    return 'policy_unverified';
  const codexHome = joinNative(nativePath(homedir()), '.codex');
  if (process.env.CODEX_HOME && process.env.CODEX_HOME !== codexHome) return 'policy_unverified';
  const command = async (path: string, args: string[]) =>
    (
      await exec(path, args, {
        signal,
        timeout: 4_000,
        env: { ...process.env, LC_ALL: 'C' },
      })
    ).stdout.trim();
  const processFields = async (pid: string) => {
    const fields = await Promise.all(
      ['uid', 'ppid', 'lstart', 'comm'].map(field =>
        command('/bin/ps', ['-ww', '-p', pid, '-o', field + '=']),
      ),
    );
    return {
      uid: Number(fields[0]),
      parent: fields[1],
      startedAt: Date.parse(fields[2]),
      path: fields[3],
    };
  };
  const trusted = (metadata: Stats) => metadata.uid === 0 && (metadata.mode & 0o022) === 0;
  try {
    const cwd = posixPath(session.cwd);
    const policyHome = joinPosix(posixPath(homedir()), '.codex');
    const policyDirectory = nativePath('/private/etc/codex');
    const policyPath = joinNative(policyDirectory, 'requirements.toml');
    if ((await realpath(nativePath(session.cwd))) !== session.cwd || session.cwd === '/')
      return 'policy_unverified';
    const [directory, policy] = await Promise.all([lstat(policyDirectory), lstat(policyPath)]);
    if (
      !directory.isDirectory() ||
      !policy.isFile() ||
      !trusted(directory) ||
      !trusted(policy) ||
      policy.size > 4096
    )
      return 'policy_unverified';
    const normalize = (value: string) =>
      value
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#'))
        .join('\n');
    if (
      normalize(await readFile(policyPath, { encoding: 'utf8', signal })) !==
      normalize(desktopQueuePolicy(cwd))
    )
      return 'policy_unverified';
    const lock = joinNative(codexHome, 'thread-writer-locks', session.sessionId + '.lock');
    const lockMetadata = await lstat(lock).catch(() => undefined);
    if (!lockMetadata) return 'not_loaded';
    if (!lockMetadata.isFile() || lockMetadata.uid !== process.getuid?.())
      return 'policy_unverified';
    const writerPid = await command('/usr/sbin/lsof', ['-nP', '-t', lock]).catch(() => '');
    if (!writerPid) return 'not_loaded';
    if (!/^\d+$/.test(writerPid)) return 'policy_unverified';
    const writer = await processFields(writerPid);
    if (
      writer.path !== macDesktopCodex ||
      writer.uid !== process.getuid?.() ||
      !/^\d+$/.test(writer.parent)
    )
      return 'policy_unverified';
    const parent = await processFields(writer.parent);
    if (parent.path !== desktop || parent.uid !== writer.uid) return 'policy_unverified';
    const state = assessDesktopReadiness({
      policyModifiedAt: Math.max(policy.mtimeMs, policy.ctimeMs),
      desktopStartedAt: parent.startedAt,
      writerStartedAt: writer.startedAt,
    });
    if (state !== 'ready') return state;
    const version = await command('/usr/libexec/PlistBuddy', [
      '-c',
      'Print :CFBundleShortVersionString',
      '/Applications/ChatGPT.app/Contents/Info.plist',
    ]);
    if (version !== '26.1111.71025') return 'unsupported';
    await command('/usr/bin/codesign', [
      '--verify',
      '--strict',
      '-R=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"',
      macDesktopCodex,
    ]);
    const handles = await command('/usr/sbin/lsof', ['-nP', '-a', '-p', writerPid, '-Fn']);
    const sessions = joinPosix(policyHome, 'sessions');
    const rollout = handles
      .split('\n')
      .find(item => item[0] === 'n' && isRollout(item.slice(1), sessions, session));
    if (!handles.split('\n').includes('n' + lock) || !rollout) return 'not_loaded';
    const rows = await readDesktopRollout(nativePath(rollout.slice(1)));
    const latest = rows.findLast(row => row.type === 'turn_context');
    if (
      !latest ||
      Date.parse(latest.timestamp) < writer.startedAt ||
      !verifyTurnPolicy(latest, cwd, policyHome)
    )
      return 'policy_unverified';
    if (turnId) {
      const observed = rows.findLast(
        row => row.type === 'turn_context' && row.payload.turn_id === turnId,
      );
      if (
        !observed ||
        Date.parse(observed.timestamp) < writer.startedAt ||
        !verifyTurnPolicy(observed, cwd, policyHome)
      )
        return 'policy_unverified';
    }
    const lastTask = rows.findLast(
      row =>
        row.type === 'event_msg' &&
        ['task_started', 'task_complete', 'turn_aborted'].includes(row.payload.type ?? ''),
    );
    const [currentPolicy, currentLock, currentWriter, verifiedPid] = await Promise.all([
      lstat(policyPath),
      lstat(lock),
      processFields(writerPid),
      command('/usr/sbin/lsof', ['-nP', '-t', lock]),
    ]);
    if (
      !trusted(currentPolicy) ||
      currentPolicy.ino !== policy.ino ||
      currentPolicy.ctimeMs !== policy.ctimeMs ||
      currentLock.ino !== lockMetadata.ino ||
      currentWriter.startedAt !== writer.startedAt ||
      verifiedPid !== writerPid
    )
      return 'policy_unverified';
    return signal.aborted
      ? 'policy_unverified'
      : lastTask?.payload.type === 'task_started'
        ? 'busy'
        : 'ready';
  } catch {
    return 'policy_unverified';
  }
}
