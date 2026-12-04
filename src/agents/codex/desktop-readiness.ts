import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { isPosixSubPath, joinNative, nativePath, posixPath } from '../../lib/path.js';
import type { SessionRef } from '../../core/contracts.js';
import { windowsDesktopWriter, type DesktopWriter } from './windows-desktop.js';

const exec = promisify(execFile);
type Command = (bin: string, args: string[]) => Promise<string>;

// Listing has no lock yet. Require all verified Desktop children to agree on the image.
// Delivery always uses the one process holding the target thread's lock.
export async function macWriter(
  lock: string | undefined,
  uid: number,
  command: Command,
): Promise<DesktopWriter> {
  async function processInfo(pid: string) {
    const row = await command('/bin/ps', ['-ww', '-p', pid, '-o', 'uid=,ppid=,lstart=,comm=']);
    const match = /^(\d+)\s+(\d+)\s+(.+?\d{4})\s+(\/.+)$/.exec(row.trim());
    if (!match || Number(match[1]) !== uid) throw new Error('Unknown process');
    return { pid, parent: match[2], started: Date.parse(match[3]), path: posixPath(match[4]) };
  }
  async function inspect(pid: string) {
    const child = await processInfo(pid);
    const parent = await processInfo(child.parent);
    const helperRoot =
      /^(.+\.app\/Contents)\/Frameworks\/Codex Framework\.framework\/Versions\/\d+(?:\.\d+)*\/Helpers\/Codex \(Aperitif\)\.app\/Contents\/MacOS\/Codex \(Aperitif\)$/.exec(parent.path)?.[1];
    const main = helperRoot ? await processInfo(parent.parent) : parent;
    const root = /^(.+\.app\/Contents)\/MacOS\/(?:ChatGPT|Codex)$/.exec(main.path)?.[1];
    if (
      !root ||
      (helperRoot &&
        (helperRoot !== root ||
          child.path !== root + '/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex' ||
          !(main.started <= parent.started))) ||
      !(parent.started <= child.started) ||
      !child.path.endsWith('/codex') ||
      !isPosixSubPath(posixPath(root), child.path)
    )
      throw new Error('Unknown Desktop child');
    const chain = helperRoot ? [child, parent, main] : [child, parent];
    for (const { path: file } of chain) {
      await command('/usr/bin/codesign', [
        '--verify',
        '--strict',
        '-R=anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"',
        file,
      ]);
    }
    return {
      executable: String(child.path),
      identity: chain.flatMap(proc => [proc.pid, proc.started]).join('/'),
    };
  }
  try {
    if (lock) {
      const pid = await command('/usr/sbin/lsof', ['-nP', '-t', lock]).catch(error => {
        if (error.code === 1) return '';
        throw error;
      });
      if (!pid) return 'not_loaded';
      if (!/^\d+$/.test(pid)) return 'unsupported';
      return await inspect(pid);
    }
    const rows = await command('/bin/ps', ['-Aww', '-o', 'pid=,comm=']);
    const images = new Map<string, Awaited<ReturnType<typeof inspect>>>();
    for (const row of rows.split('\n')) {
      const pid = /^\s*(\d+)\s+\/.+\.app\/Contents\/.+\/codex$/.exec(row)?.[1];
      if (!pid) continue;
      const writer = await inspect(pid).catch(() => undefined);
      if (writer) images.set(writer.executable, writer);
    }
    return images.size === 1 ? [...images.values()][0] : 'not_loaded';
  } catch {
    return 'unsupported';
  }
}

export async function desktopWriter(
  session: SessionRef | undefined,
  signal: AbortSignal,
): Promise<DesktopWriter> {
  if (process.platform === 'win32') return windowsDesktopWriter(session, signal);
  if (process.platform !== 'darwin' || !process.getuid) return 'unsupported';
  if (session && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(session.sessionId))
    return 'unsupported';
  const home = process.env.CODEX_HOME
    ? nativePath(process.env.CODEX_HOME)
    : joinNative(nativePath(homedir()), '.codex');
  const lock = session && joinNative(home, 'thread-writer-locks', session.sessionId + '.lock');
  return macWriter(lock, process.getuid(), async (file, args) =>
    (
      await exec(file, args, {
        signal,
        timeout: 4000,
        env: { ...process.env, LC_ALL: 'C' },
      })
    ).stdout.trim(),
  );
}

export async function desktopExecutable() {
  const writer = await desktopWriter(undefined, AbortSignal.timeout(10_000));
  if (typeof writer === 'string') throw new Error('请启动 ChatGPT Desktop 并打开 Codex 会话');
  return writer.executable;
}
