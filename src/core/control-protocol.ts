import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { Socket } from 'node:net'
import type { BindInput, ChatRef } from './contracts.js'

export type RobotInput = { id?: string; name: string; appKey: string; appSecret: string }
export type ControlRequest =
  | { command: 'status' | 'start' | 'stop' | 'shutdown' | 'openWeb' | 'listRobots' | 'listChats' | 'listSessions' | 'listBindings' }
  | { command: 'testRobot' | 'saveRobot'; robot: RobotInput }
  | { command: 'bind'; binding: BindInput }
  | { command: 'unbind'; chat: ChatRef }

export type ControlResponse = { ok: true; data?: unknown } | { ok: false; code: string; message: string }
export type ControlHandler = (request: ControlRequest) => Promise<ControlResponse>

export function controlPaths(directory = process.env.SESSION_TO_BOT_HOME ?? (
  process.platform === 'win32' ? join(process.env.LOCALAPPDATA || homedir(), 'SessionToBot') : join(homedir(), '.session-to-bot')
)) {
  directory = resolve(/* turbopackIgnore: true */ directory)
  const identity = (process.platform === 'win32' ? directory.toLowerCase() : directory) + ':' + (process.getuid?.() ?? '')
  const hash = createHash('sha256').update(identity).digest('hex').slice(0, 24)
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\session-to-bot-' + hash : join(directory, 'control.sock')
  // Unix sockets have a short pathname limit on macOS.
  const address = process.platform !== 'win32' && Buffer.byteLength(socket) >= 100
    ? join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'stb-' + hash, 'control.sock')
    : socket
  return { directory, socket: address, socketDirectory: dirname(address), keyFile: join(directory, 'control.key') }
}

export type ControlPaths = ReturnType<typeof controlPaths>
export const errorResponse = (code: string, message: string): ControlResponse => ({ ok: false, code, message })
export const proof = (key: string, role: 'server' | 'client', nonce: string) => createHmac('sha256', key).update(role + ':' + nonce).digest('hex')
export const noncePattern = /^[0-9a-f]{64}$/

export function validProof(expected: string, actual: unknown) {
  return typeof actual === 'string' && noncePattern.test(actual)
    && timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'))
}

export function frames(socket: Socket) {
  const input = createInterface({ input: socket, crlfDelay: Infinity })
  let size = 0
  socket.on('data', data => {
    size += data.length
    if (size > 4 * 1024 * 1024) socket.destroy()
  })
  const iterator = input[Symbol.asyncIterator]()
  return async () => {
    const { value, done } = await iterator.next()
    if (done) throw new Error('Control connection closed')
    const data: unknown = JSON.parse(value)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid control message')
    return data as Record<string, unknown>
  }
}

const noPayload = new Set(['status', 'start', 'stop', 'shutdown', 'openWeb', 'listRobots', 'listChats', 'listSessions', 'listBindings'])
const record = (value: unknown): Record<string, unknown> | undefined => (
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
)
function nonempty(value: unknown, limit = 512): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= limit
}
function chatRef(value: unknown): value is ChatRef {
  const chat = record(value)
  return Boolean(chat && nonempty(chat.robotId) && nonempty(chat.chatId))
}

export function parseControlRequest(payload: unknown): ControlRequest | undefined {
  const body = record(payload)
  if (!body || typeof body.command !== 'string') return
  const command = body.command
  if (noPayload.has(command)) return { command } as ControlRequest
  if (command === 'unbind' && chatRef(body.chat)) return { command, chat: body.chat }
  if (command === 'testRobot' || command === 'saveRobot') {
    const robot = record(body.robot)
    if (!robot || !nonempty(robot.name, 80) || !nonempty(robot.appKey) || !nonempty(robot.appSecret)
      || (robot.id !== undefined && !nonempty(robot.id))) return
    return { command, robot: { id: robot.id as string | undefined, name: robot.name.trim(), appKey: robot.appKey.trim(), appSecret: robot.appSecret.trim() } }
  }
  if (command === 'bind') {
    const binding = record(body.binding)
    const session = record(binding?.session)
    if (!binding || !chatRef(binding.chat) || session?.agent !== 'codex' || !nonempty(session.sessionId)
      || !Array.isArray(binding.allowedSenderIds) || binding.allowedSenderIds.length > 200
      || !binding.allowedSenderIds.every(id => nonempty(id))) return
    return { command, binding: { chat: binding.chat, session: { agent: 'codex', sessionId: session.sessionId }, allowedSenderIds: binding.allowedSenderIds } }
  }
}
