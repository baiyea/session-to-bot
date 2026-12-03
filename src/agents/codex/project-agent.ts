import { link, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from '../../lib/fs.js';
import { homedir } from 'node:os';
import {
  isNativeSubPath,
  joinNative,
  nativeChildParts,
  nativeName,
  nativePath,
  type NativePath,
} from '../../lib/path.js';
import type { ProjectAgent, SessionRef } from '../../core/contracts.js';
import { createCodexAgent, initializeCodex, projectPermission } from './agent.js';
import { openAppServer, type Rpc } from './app-server.js';

export function createProjectAgent(
  executable: string,
  directory: NativePath,
): ProjectAgent & { close(): Promise<void> } {
  const desktopHome = process.env.CODEX_HOME
    ? nativePath(process.env.CODEX_HOME)
    : joinNative(nativePath(homedir()), '.codex');
  let owned: Rpc | undefined;
  let tail = Promise.resolve();
  let closed = false;

  function serialize<T>(run: () => Promise<T>) {
    const next = tail.then(run);
    tail = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  async function backend() {
    if (closed) throw new Error('项目后台已关闭');
    if (owned) return owned;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const metadata = await lstat(directory);
    if (
      !metadata.isDirectory() ||
      (process.getuid && (metadata.uid !== process.getuid() || metadata.mode & 0o077))
    ) {
      throw new Error('项目数据目录权限不安全');
    }
    // Load only SessionToBot settings in the isolated Codex home.
    const config = `approval_policy = "never"
default_permissions = "${projectPermission}"
web_search = "disabled"
[features]
plugins = false
memories = false
[permissions.${projectPermission}.filesystem]
":root" = "deny"
":minimal" = "read"
":tmpdir" = "deny"
":slash_tmp" = "deny"
[permissions.${projectPermission}.filesystem.":workspace_roots"]
"." = "read"
[permissions.${projectPermission}.network]
enabled = false
`;
    await writeFile(joinNative(directory, 'config.toml'), config, {
      flag: 'wx',
      mode: 0o600,
    }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (closed) throw new Error('项目后台已关闭');
    const rpc = openAppServer(executable, { ...process.env, CODEX_HOME: directory });
    owned = rpc;
    try {
      await initializeCodex(rpc, true);
      const { account } = (await rpc.request('account/read', { refreshToken: false })) as {
        account: unknown;
      };
      if (!account) {
        const { tokens } = JSON.parse(
          await readFile(joinNative(desktopHome, 'auth.json'), 'utf8'),
        ) as {
          tokens?: { access_token?: string; account_id?: string };
        };
        if (!tokens?.access_token || !tokens.account_id) throw new Error('Codex 未登录');
        // Codex receives the current access token through stdio. The desktop refresh token stays in its own home.
        await rpc.request('account/login/start', {
          type: 'chatgptAuthTokens',
          accessToken: tokens.access_token,
          chatgptAccountId: tokens.account_id,
        });
      }
      return rpc;
    } catch (error) {
      owned = undefined;
      rpc.close();
      await rpc.waitForExit?.();
      throw error;
    }
  }

  async function fork(session: SessionRef) {
    const cwd = nativePath(session.cwd);
    const source = openAppServer(executable);
    let sourcePath: NativePath;
    let sourceParts: string[];
    try {
      await initializeCodex(source);
      const { thread } = (await source.request('thread/read', {
        threadId: session.sessionId,
        includeTurns: false,
      })) as {
        thread: { id: string; cwd: string; path: string };
      };
      if (thread.id !== session.sessionId || thread.cwd !== cwd || !thread.path)
        throw new Error('原会话已变更');
      sourcePath = await realpath(nativePath(thread.path));
      const originalSessions = await realpath(joinNative(desktopHome, 'sessions'));
      if (
        !isNativeSubPath(originalSessions, sourcePath) ||
        !nativeName(sourcePath).endsWith(session.sessionId + '.jsonl')
      ) {
        throw new Error('原会话路径不匹配');
      }
      sourceParts = nativeChildParts(originalSessions, sourcePath);
    } finally {
      source.close();
    }
    const rpc = await backend();
    const sessions = joinNative(directory, 'sessions');
    const snapshot = joinNative(sessions, ...sourceParts);
    // Check each existing parent before creating anything beneath it.
    let parent = directory;
    for (const part of ['sessions', ...sourceParts.slice(0, -1)]) {
      parent = joinNative(parent, part);
      await mkdir(parent, { mode: 0o700 }).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
      if (!(await lstat(parent)).isDirectory()) throw new Error('项目会话路径不匹配');
    }
    const staging = await mkdtemp(joinNative(directory, '.import-'));
    try {
      const bytes = await readFile(sourcePath);
      const pending = joinNative(staging, nativeName(sourcePath));
      await writeFile(pending, bytes.subarray(0, bytes.lastIndexOf(10) + 1), {
        flag: 'wx',
        mode: 0o600,
      });
      // Codex follows paginated history back to this immutable snapshot after a restart.
      await link(pending, snapshot).catch(async error => {
        if (error.code !== 'EEXIST') throw error;
        if (!(await lstat(snapshot)).isFile()) throw new Error('项目会话路径不匹配');
      });
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    const { thread } = (await rpc.request('thread/fork', {
      threadId: session.sessionId,
      path: snapshot,
      excludeTurns: true,
      cwd,
      runtimeWorkspaceRoots: [cwd],
      approvalPolicy: 'never',
      permissions: projectPermission,
    })) as { thread: { id: string; cwd: string; path: string } };
    if (
      !thread.id ||
      thread.id === session.sessionId ||
      thread.cwd !== cwd ||
      !isNativeSubPath(sessions, nativePath(thread.path))
    ) {
      throw new Error('项目会话路径不匹配');
    }
    return thread.id;
  }

  const runner = createCodexAgent(
    executable,
    () => {
      if (!owned) throw new Error('项目后台未连接');
      return owned;
    },
    true,
  );
  return {
    fork: session => serialize(() => fork(session)),
    continueSession: (session, text, signal) =>
      serialize(async () => {
        if (signal.aborted || closed) return { kind: 'interrupted' };
        try {
          const rpc = await backend();
          const result = await runner.continueSession(session, text, signal);
          if (result.kind !== 'completed') {
            owned = undefined;
            rpc.close();
            await rpc.waitForExit?.();
          }
          return result;
        } catch {
          const rpc = owned;
          owned = undefined;
          rpc?.close();
          await rpc?.waitForExit?.();
          return { kind: 'failed' };
        }
      }),
    async close() {
      closed = true;
      const rpc = owned;
      owned = undefined;
      rpc?.close();
      await rpc?.waitForExit?.();
    },
  };
}
