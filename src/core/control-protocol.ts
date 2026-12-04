import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { joinNative, nativePath } from '../lib/path.ts';
import { createInterface } from 'node:readline';
import type { Socket } from 'node:net';
import type {
  BindInput,
  RobotMessageCursor,
  SessionKey,
  SessionRef,
  WorkspacePlatform,
} from './contracts.js';

export type RobotInput = { id?: string; name: string; appKey: string; appSecret: string };
export type ControlRequest =
  | {
      command:
        | 'status'
        | 'start'
        | 'stop'
        | 'shutdown'
        | 'openWeb'
        | 'listRobots'
        | 'listChats'
        | 'listSessions'
        | 'listBindings';
    }
  | { command: 'testRobot' | 'saveRobot'; robot: RobotInput; session?: SessionRef }
  | { command: 'getRobotAppId'; robotId: string }
  | { command: 'bind'; binding: BindInput }
  | { command: 'unbind'; robotId: string; bindingId?: string }
  | { command: 'listWorkspaceSessions'; agent: WorkspacePlatform; refresh?: boolean }
  | { command: 'getSessionWorkspace'; key: SessionKey }
  | { command: 'listRobotMessages'; key: SessionKey; before?: RobotMessageCursor }
  | {
      command: 'startProvisioning';
      channel: 'dingtalk';
      key: SessionKey | null;
      expectedCwd?: string;
    }
  | { command: 'retryProvisioning'; id: string; expectedCwd?: string; confirmation?: string }
  | { command: 'provisioningStatus' | 'cancelProvisioning' | 'discardProvisioning'; id: string };

export type ControlResponse =
  { ok: true; data?: unknown } | { ok: false; code: string; message: string };
export type ControlHandler = (request: ControlRequest) => Promise<ControlResponse>;

export function controlPaths(
  directory = process.env.SESSION_TO_BOT_HOME ??
    (process.platform === 'win32'
      ? join(process.env.LOCALAPPDATA || homedir(), 'SessionToBot')
      : join(homedir(), '.session-to-bot')),
) {
  directory = resolve(/* turbopackIgnore: true */ directory);
  const identity =
    (process.platform === 'win32' ? directory.toLowerCase() : directory) +
    ':' +
    (process.getuid?.() ?? '');
  const hash = createHash('sha256').update(identity).digest('hex').slice(0, 24);
  const socket =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\session-to-bot-' + hash
      : join(directory, 'control.sock');
  // Unix sockets have a short pathname limit on macOS.
  const address =
    process.platform !== 'win32' && Buffer.byteLength(socket) >= 100
      ? join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'stb-' + hash, 'control.sock')
      : socket;
  const home = nativePath(directory);
  return {
    directory: home,
    socket: address,
    socketDirectory: dirname(address),
    keyFile: joinNative(home, 'control.key'),
  };
}

export type ControlPaths = ReturnType<typeof controlPaths>;
export const errorResponse = (code: string, message: string): ControlResponse => ({
  ok: false,
  code,
  message,
});
export const proof = (key: string, role: 'server' | 'client', nonce: string) =>
  createHmac('sha256', key)
    .update(role + ':' + nonce)
    .digest('hex');
export const noncePattern = /^[0-9a-f]{64}$/;

export function validProof(expected: string, actual: unknown) {
  return (
    typeof actual === 'string' &&
    noncePattern.test(actual) &&
    timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'))
  );
}

export function frames(socket: Socket) {
  const input = createInterface({ input: socket, crlfDelay: Infinity });
  let size = 0;
  socket.on('data', data => {
    size += data.length;
    if (size > 4 * 1024 * 1024) socket.destroy();
  });
  const iterator = input[Symbol.asyncIterator]();
  return async () => {
    const { value, done } = await iterator.next();
    if (done) throw new Error('Control connection closed');
    const data: unknown = JSON.parse(value);
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new Error('Invalid control message');
    return data as Record<string, unknown>;
  };
}

const noPayload = new Set([
  'status',
  'start',
  'stop',
  'shutdown',
  'openWeb',
  'listRobots',
  'listChats',
  'listSessions',
  'listBindings',
]);
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
function nonempty(value: unknown, limit = 512): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= limit;
}
function sessionKey(value: unknown): SessionKey | undefined {
  const key = record(value);
  if (key?.agent === 'codex' && nonempty(key.sessionId))
    return { agent: key.agent, sessionId: key.sessionId };
}

function historyCursor(value: unknown): RobotMessageCursor | undefined {
  const cursor = record(value);
  if (
    typeof cursor?.occurredAt === 'number' &&
    Number.isSafeInteger(cursor.occurredAt) &&
    cursor.occurredAt >= 0 &&
    typeof cursor.id === 'number' &&
    Number.isSafeInteger(cursor.id) &&
    cursor.id > 0
  ) {
    return { occurredAt: cursor.occurredAt, id: cursor.id };
  }
}

export function parseControlRequest(payload: unknown): ControlRequest | undefined {
  const body = record(payload);
  if (!body || typeof body.command !== 'string') return;
  const command = body.command;
  if (noPayload.has(command)) return { command } as ControlRequest;
  if (command === 'listWorkspaceSessions' && (body.agent === 'codex' || body.agent === 'claude')) {
    return { command, agent: body.agent, ...(body.refresh === true ? { refresh: true } : {}) };
  }
  if (command === 'startProvisioning' && body.channel === 'dingtalk') {
    const key = sessionKey(body.key);
    if (body.expectedCwd !== undefined && (!key || typeof body.expectedCwd !== 'string')) return;
    if (key || body.key === null)
      return { command, key: key ?? null, channel: body.channel, expectedCwd: body.expectedCwd };
  }
  if (command === 'retryProvisioning' && nonempty(body.id, 64)) {
    if (body.expectedCwd !== undefined && !nonempty(body.expectedCwd, 32768)) return;
    if (body.confirmation !== undefined && !nonempty(body.confirmation, 64)) return;
    return { command, id: body.id, expectedCwd: body.expectedCwd, confirmation: body.confirmation };
  }
  if (
    (command === 'provisioningStatus' ||
      command === 'cancelProvisioning' ||
      command === 'discardProvisioning') &&
    nonempty(body.id, 64)
  ) {
    return { command, id: body.id };
  }
  if (command === 'getSessionWorkspace' || command === 'listRobotMessages') {
    const key = sessionKey(body.key);
    if (!key) return;
    if (command === 'getSessionWorkspace' || body.before === undefined) return { command, key };
    const before = historyCursor(body.before);
    if (before) return { command, key, before };
    return;
  }
  if (command === 'getRobotAppId' && nonempty(body.robotId))
    return { command, robotId: body.robotId };
  if (command === 'unbind' && nonempty(body.robotId)) {
    if (body.bindingId === undefined) return { command, robotId: body.robotId };
    if (nonempty(body.bindingId))
      return { command, robotId: body.robotId, bindingId: body.bindingId };
  }
  if (command === 'testRobot' || command === 'saveRobot') {
    const robot = record(body.robot);
    if (
      !robot ||
      !nonempty(robot.name, 80) ||
      !nonempty(robot.appKey) ||
      !nonempty(robot.appSecret) ||
      (robot.id !== undefined && !nonempty(robot.id))
    )
      return;
    let session: SessionRef | undefined;
    if (body.session !== undefined) {
      const key = sessionKey(body.session);
      const cwd = record(body.session)?.cwd;
      if (command !== 'saveRobot' || robot.id !== undefined || !key || typeof cwd !== 'string')
        return;
      session = { ...key, cwd };
    }
    return {
      command,
      ...(session && { session }),
      robot: {
        id: robot.id as string | undefined,
        name: robot.name.trim(),
        appKey: robot.appKey.trim(),
        appSecret: robot.appSecret.trim(),
      },
    };
  }
  if (command === 'bind') {
    const binding = record(body.binding);
    const session = sessionKey(binding?.session);
    if (!session || !nonempty(binding?.robotId)) return;
    if (binding.replace !== undefined) return;
    const { expectedCwd } = binding;
    if (expectedCwd !== undefined && typeof expectedCwd !== 'string') return;
    return { command, binding: { robotId: binding.robotId, session, expectedCwd } };
  }
}
