import { link, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, isAbsolute, sep } from 'node:path'
import type { ProjectAgent, SessionRef } from '../../core/contracts.js'
import { createCodexAgent, initializeCodex, projectPermission } from './agent.js'
import { openAppServer, type Rpc } from './app-server.js'

const contains = (directory: string, path: string) => {
  const rel = relative(directory, path)
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

export function createProjectAgent(executable: string, directory: string): ProjectAgent & { close(): Promise<void> } {
  const desktopHome = process.env.CODEX_HOME || join(homedir(), '.codex')
  let owned: Rpc | undefined
  let tail = Promise.resolve()
  let closed = false

  function serialize<T>(run: () => Promise<T>) {
    const next = tail.then(run)
    tail = next.then(() => {}, () => {})
    return next
  }

  async function backend() {
    if (closed) throw new Error('项目后台已关闭')
    if (owned) return owned
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const metadata = await lstat(directory)
    if (!metadata.isDirectory() || (process.getuid && (metadata.uid !== process.getuid() || metadata.mode & 0o077))) {
      throw new Error('项目数据目录权限不安全')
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
`
    await writeFile(join(directory, 'config.toml'), config, { flag: 'wx', mode: 0o600 })
      .catch(error => { if (error.code !== 'EEXIST') throw error })
    if (closed) throw new Error('项目后台已关闭')
    const rpc = openAppServer(executable, { ...process.env, CODEX_HOME: directory })
    owned = rpc
    try {
      await initializeCodex(rpc, true)
      const { account } = await rpc.request('account/read', { refreshToken: false }) as { account: unknown }
      if (!account) {
        const { tokens } = JSON.parse(await readFile(join(desktopHome, 'auth.json'), 'utf8')) as {
          tokens?: { access_token?: string; account_id?: string }
        }
        if (!tokens?.access_token || !tokens.account_id) throw new Error('Codex 未登录')
        // Codex receives the current access token through stdio. The desktop refresh token stays in its own home.
        await rpc.request('account/login/start', { type: 'chatgptAuthTokens',
          accessToken: tokens.access_token, chatgptAccountId: tokens.account_id })
      }
      return rpc
    } catch (error) {
      owned = undefined
      rpc.close()
      await rpc.waitForExit?.()
      throw error
    }
  }

  async function fork(session: SessionRef) {
    const source = openAppServer(executable)
    let sourcePath: string
    let sourceRelativePath: string
    try {
      await initializeCodex(source)
      const { thread } = await source.request('thread/read', { threadId: session.sessionId, includeTurns: false }) as {
        thread: { id: string; cwd: string; path: string }
      }
      if (thread.id !== session.sessionId || thread.cwd !== session.cwd || !thread.path) throw new Error('原会话已变更')
      sourcePath = await realpath(thread.path)
      const originalSessions = await realpath(join(desktopHome, 'sessions'))
      if (!contains(originalSessions, sourcePath) || !basename(sourcePath).endsWith(session.sessionId + '.jsonl')) {
        throw new Error('原会话路径不匹配')
      }
      sourceRelativePath = relative(originalSessions, sourcePath)
    } finally { source.close() }
    const rpc = await backend()
    const sessions = join(directory, 'sessions')
    const snapshot = join(sessions, sourceRelativePath)
    const staging = await mkdtemp(join(directory, '.import-'))
    try {
      const bytes = await readFile(sourcePath)
      const pending = join(staging, basename(sourcePath))
      await writeFile(pending, bytes.subarray(0, bytes.lastIndexOf(10) + 1), { flag: 'wx', mode: 0o600 })
      await mkdir(dirname(snapshot), { mode: 0o700, recursive: true })
      // Codex follows paginated history back to this immutable snapshot after a restart.
      await link(pending, snapshot).catch(error => { if (error.code !== 'EEXIST') throw error })
    } finally { await rm(staging, { recursive: true, force: true }) }
    const { thread } = await rpc.request('thread/fork', {
      threadId: session.sessionId, path: snapshot, excludeTurns: true, cwd: session.cwd,
      runtimeWorkspaceRoots: [session.cwd], approvalPolicy: 'never', permissions: projectPermission,
    }) as { thread: { id: string; cwd: string; path: string } }
    if (!thread.id || thread.id === session.sessionId || thread.cwd !== session.cwd || !contains(sessions, thread.path)) {
      throw new Error('项目会话路径不匹配')
    }
    return thread.id
  }

  const runner = createCodexAgent(executable, () => {
    if (!owned) throw new Error('项目后台未连接')
    return owned
  }, true)
  return {
    fork: session => serialize(() => fork(session)),
    continueSession: (session, text, signal) => serialize(async () => {
      if (signal.aborted || closed) return { kind: 'interrupted' }
      try {
        const rpc = await backend()
        const result = await runner.continueSession(session, text, signal)
        if (result.kind !== 'completed') {
          owned = undefined
          rpc.close()
          await rpc.waitForExit?.()
        }
        return result
      } catch {
        const rpc = owned
        owned = undefined
        rpc?.close()
        await rpc?.waitForExit?.()
        return { kind: 'failed' }
      }
    }),
    async close() {
      closed = true
      const rpc = owned
      owned = undefined
      rpc?.close()
      await rpc?.waitForExit?.()
    },
  }
}
