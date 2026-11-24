import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createCodexAgent } from '../agents/codex/agent.js'
import { controlPaths, startControlServer } from './control.js'
import { credentialStore } from './credentials.js'
import { createRuntime } from './runtime.js'
import { openStore } from './store.js'
import { createAdminWeb } from './web-server.js'
import { errorResponse } from './control-protocol.js'

function codexExecutable() {
  if (process.env.SESSION_TO_BOT_CODEX) return process.env.SESSION_TO_BOT_CODEX
  if (process.platform === 'darwin') {
    const bundled = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
    for (const path of [bundled, join(homedir(), '.local/bin/codex'), '/opt/homebrew/bin/codex', '/usr/local/bin/codex']) {
      if (existsSync(path)) return path
    }
  }
  return process.platform === 'win32' ? 'codex.exe' : 'codex'
}

async function main() {
  const paths = controlPaths()
  let runtime: ReturnType<typeof createRuntime> | undefined
  let shutdown: (() => void) | undefined
  let closing = false
  const server = await startControlServer(async request => {
    if (closing) return errorResponse('unavailable', '后台正在退出')
    if (!runtime) return errorResponse('starting', '后台正在启动')
    if (request.command === 'shutdown') {
      closing = true
      const response = await runtime.stop()
      setImmediate(() => { void shutdown?.() })
      return response
    }
    return runtime.handle(request)
  }, paths)
  const store = openStore(join(paths.directory, 'bridge.sqlite'))
  store.recoverInterrupted()
  const web = createAdminWeb()
  runtime = createRuntime({
    store, credentials: credentialStore(), agent: createCodexAgent(codexExecutable()),
    openWeb: web.open,
  })
  shutdown = async () => {
    await Promise.all([server.close(), web.close()])
    store.close()
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      if (closing) return
      closing = true
      void runtime?.stop().finally(() => shutdown?.())
    })
  }
}

void main().catch(error => {
  const unavailable = (error as NodeJS.ErrnoException).code === 'EADDRINUSE'
  if (!unavailable) console.error('桥接后台启动失败')
  process.exit(unavailable ? 0 : 1)
})
