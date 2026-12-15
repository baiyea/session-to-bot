import type {
  BindInput,
  RobotMessageCursor,
  SessionKey,
  SessionRef,
  WorkspacePlatform,
} from './models.js';
export type RobotInput = {
  id?: string;
  name: string;
  channelId?: string;
  fields?: Record<string, unknown>;
  [field: string]: unknown;
};
export type ControlRequest =
  | {
      command:
        | 'status'
        | 'capabilities'
        | 'quiesce'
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
  | { command: 'getRobotAppId' | 'retryRobotName'; robotId: string }
  | { command: 'bind'; binding: BindInput }
  | { command: 'unbind'; robotId: string; bindingId?: string }
  | { command: 'listWorkspaceSessions'; agent: WorkspacePlatform; refresh?: boolean }
  | { command: 'getSessionWorkspace'; key: SessionKey }
  | { command: 'listRobotMessages'; key: SessionKey; before?: RobotMessageCursor }
  | {
      command: 'startProvisioning';
      channel: string;
      robotId?: string;
      newOnly?: boolean;
      key: SessionKey | null;
      expectedCwd?: string;
    }
  | { command: 'retryProvisioning'; id: string; expectedCwd?: string; confirmation?: string }
  | { command: 'submitProvisioningPin'; id: string; pin: string }
  | { command: 'provisioningStatus' | 'cancelProvisioning' | 'discardProvisioning'; id: string };

export type ControlResponse =
  { ok: true; data?: unknown } | { ok: false; code: string; message: string };
export type ControlHandler = (request: ControlRequest) => Promise<ControlResponse>;
import { z } from 'zod';
const id = z.string().trim().min(1);
const named = z.strictObject({ id, name: id });
const robotKey = z.strictObject({ robotId: id });
const sessionKey = z.strictObject({ agent: id, sessionId: id });
const bindInput = sessionKey.extend({ robotId: id });
export const bindingSchema = bindInput.extend({ id });
export const cursorSchema = z.strictObject({
  time: z.int(),
  file: z.string().regex(/^[a-f0-9]{64}$/),
  offset: z.int().nonnegative(),
});
export const rowSchema = z.strictObject({
  type: z.enum(['in', 'out']),
  channelId: id,
  robotId: id,
  chatId: z.string().min(1),
  bindingId: id,
  messageId: z.string().optional(),
  time: z.int(),
  text: z.string(),
});
const setup = z.strictObject({ platform: id, input: z.record(z.string(), z.unknown()).optional() });
const auth = z.strictObject({ id });
const plain = <T extends string>(command: T) => z.strictObject({ command: z.literal(command) });
const withData = <T extends string, S extends z.ZodType>(command: T, data: S) =>
  plain(command).extend({ data });
export const controlRequest = z.discriminatedUnion('command', [
  plain('status'),
  plain('start'),
  plain('stop'),
  plain('daemon.shutdown'),
  plain('web.open'),
  plain('channel.list'),
  plain('agents.list'),
  plain('channel.robot.list'),
  plain('channel.binding.list'),
  withData('channel.robot.add', setup),
  withData('channel.robot.update', setup.extend({ robotId: id })),
  withData('channel.robot.show', robotKey),
  withData('channel.robot.remove', robotKey),
  withData('channel.robot.test', robotKey),
  withData('channel.bind', bindInput),
  withData('channel.unbind', robotKey.extend({ bindingId: id.optional() })),
  withData(
    'channel.message.list',
    robotKey.extend({ before: cursorSchema.optional(), limit: z.int().min(1).max(500).optional() }),
  ),
  withData('agents.session.list', z.strictObject({ agent: id })),
  withData('agents.session.show', sessionKey),
  withData('auth.status', auth),
  withData('auth.pin', auth.extend({ pin: id })),
  withData('auth.cancel', auth),
]);
export type Request = z.infer<typeof controlRequest>;
const robot = named.extend({
  channelId: id,
  status: z.enum(['stopped', 'connected', 'disconnected', 'error']),
});
const step = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('success'), robot }),
  auth.extend({ state: z.enum(['waiting', 'pin_required']), url: id, expiresAt: z.number() }),
  z.strictObject({ state: z.enum(['failed', 'expired', 'cancelled']), message: id }),
]);
const session = named.extend({ cwd: z.string().optional(), availability: z.string().optional() });
const description = named.extend({
  setup: z.enum(['manual', 'qr']),
  fields: z.array(
    z.strictObject({
      key: id,
      label: id,
      type: z.enum(['text', 'password']),
      required: z.boolean(),
      sensitive: z.boolean(),
    }),
  ),
});
const status = z.strictObject({ running: z.boolean(), pid: z.int().nullable(), version: id });
const failure = z.strictObject({ ok: z.literal(false), code: id, message: id });
const result = <S extends z.ZodType>(data: S) =>
  z.union([z.strictObject({ ok: z.literal(true), data }), failure]);
const done = result(z.null());
export const responses = {
  status: result(status),
  start: result(status),
  stop: result(status),
  'daemon.shutdown': result(status),
  'web.open': result(z.strictObject({ url: id })),
  'agents.list': result(named.array()),
  'agents.session.list': result(session.array()),
  'agents.session.show': result(session),
  'channel.list': result(description.array()),
  'channel.robot.list': result(robot.array()),
  'channel.robot.show': result(robot),
  'channel.robot.add': result(step),
  'channel.robot.update': result(step),
  'channel.robot.remove': done,
  'channel.robot.test': done,
  'auth.status': result(step),
  'auth.pin': result(step),
  'auth.cancel': done,
  'channel.bind': result(bindingSchema),
  'channel.unbind': done,
  'channel.binding.list': result(bindingSchema.array()),
  'channel.message.list': result(
    z.strictObject({ items: rowSchema.array(), nextCursor: cursorSchema.optional() }),
  ),
} satisfies Record<Request['command'], z.ZodType>;
export type Response<K extends Request['command'] = Request['command']> = z.infer<
  (typeof responses)[K]
>;
export type Data<K extends Request['command']> = Extract<Response<K>, { ok: true }>['data'];
