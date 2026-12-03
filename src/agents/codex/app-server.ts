import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

type RpcId = string | number
type JsonObject = Record<string, unknown>

export class CodexActiveWriterError extends Error {}

export class CodexRpcResponseError extends Error {
  constructor(readonly code: number | undefined) { super('Codex App Server 拒绝请求') }
}

export interface Rpc {
  request(method: string, params: JsonObject): Promise<unknown>
  notify(method: string, params?: JsonObject): void
  respond(id: RpcId, result: JsonObject): void
  reject(id: RpcId): void
  onMessage(handler: (message: JsonObject) => void): void
  onClose(handler: () => void): void
  close(): void
  waitForExit?(): Promise<void>
}

export function openAppServer(executable: string, env = process.env): Rpc {
  const args = ['app-server', '--listen', 'stdio://']
  const script = executable.toLowerCase().endsWith('.js')
  const child = spawn(script ? process.execPath : executable, script ? [executable, ...args] : args, {
    windowsHide: true,
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines = createInterface({ input: child.stdout })
  const exited = new Promise<void>(resolve => child.once('close', () => resolve()))
  const pending = new Map<RpcId, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  let nextId = 0
  let closed = false
  let onMessage: (message: JsonObject) => void = () => {}
  let onClose = () => {}

  function finish() {
    if (closed) return
    closed = true
    lines.close()
    for (const reply of pending.values()) reply.reject(new Error('Codex App Server 已退出'))
    pending.clear()
    onClose()
  }

  function send(message: JsonObject) {
    if (!closed) child.stdin.write(JSON.stringify(message) + '\n')
  }

  child.on('error', finish)
  child.on('exit', finish)
  child.stdin.on('error', finish)
  lines.on('line', line => {
    let message: JsonObject
    try { message = JSON.parse(line) } catch {
      finish()
      child.kill()
      return
    }
    if (!message || typeof message !== 'object') return
    const { id, method } = message
    if (typeof method === 'string') {
      onMessage(message)
    } else if ((typeof id === 'string' || typeof id === 'number') && pending.has(id)) {
      const reply = pending.get(id)!
      pending.delete(id)
      const error = message.error as { code?: unknown; message?: unknown } | undefined
      if (error) {
        const activeWriter = error.code === -32600 && typeof error.message === 'string'
          && error.message.includes('already has an active writer')
        reply.reject(activeWriter ? new CodexActiveWriterError('Codex 会话已有写入进程')
          : new CodexRpcResponseError(typeof error.code === 'number' ? error.code : undefined))
      } else reply.resolve(message.result)
    }
  })

  return {
    request(method, params) {
      if (closed) return Promise.reject(new Error('Codex App Server 已退出'))
      const id = ++nextId
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error('Codex App Server 请求超时'))
        }, 30_000)
        pending.set(id, {
          resolve(value) { clearTimeout(timer); resolve(value) },
          reject(error) { clearTimeout(timer); reject(error) },
        })
        send({ id, method, params })
      })
    },
    notify(method, params) { send({ method, params }) },
    respond(id, result) { send({ id, result }) },
    reject(id) { send({ id, error: { code: -32601, message: 'Unsupported client request' } }) },
    onMessage(handler) { onMessage = handler },
    onClose(handler) { onClose = handler; if (closed) handler() },
    close() {
      finish()
      child.stdin.end()
      child.kill()
    },
    waitForExit: () => exited,
  }
}
