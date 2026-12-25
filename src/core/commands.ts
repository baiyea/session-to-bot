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
const fields = z.record(z.string(), z.unknown());
const setup = z.strictObject({ platform: id, input: fields.optional() });
const auth = z.strictObject({ id });
const plain = <T extends string>(command: T) => z.strictObject({ command: z.literal(command) });
const withData = <T extends string, S extends z.ZodType>(command: T, data: S) =>
  plain(command).extend({ data });
export const controlRequest = z.discriminatedUnion('command', [
  plain('status'),
  plain('start'),
  plain('stop'),
  plain('daemon.shutdown'),
  withData('update.health', z.strictObject({ token: z.string().regex(/^[a-f0-9]{64}$/) })),
  withData('update.shutdown', z.strictObject({ token: z.string().regex(/^[a-f0-9]{64}$/) })),
  plain('web.open'),
  plain('channel.list'),
  plain('agents.list'),
  plain('channel.robot.list'),
  plain('channel.binding.list'),
  withData('channel.robot.add', setup),
  withData('channel.robot.validate', setup.extend({ input: fields, robotId: id.optional() })),
  withData('channel.robot.update', setup.extend({ robotId: id })),
  withData('channel.robot.show', robotKey),
  withData('channel.robot.remove', robotKey),
  withData('channel.robot.test', robotKey),
  withData('channel.bind', bindInput.extend({ expectedCwd: z.string().optional() })),
  withData('channel.unbind', robotKey.extend({ bindingId: id.optional() })),
  withData(
    'channel.message.list',
    robotKey.extend({
      bindingId: id.optional(),
      before: cursorSchema.optional(),
      limit: z.int().min(1).max(500).optional(),
    }),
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
  appId: id.optional(),
  status: z.enum(['stopped', 'connected', 'disconnected', 'error']),
});
const step = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('success'), robot }),
  auth.extend({ state: z.enum(['waiting', 'pin_required']), url: id, expiresAt: z.number() }),
  z.strictObject({ state: z.enum(['failed', 'expired', 'cancelled']), message: id }),
]);
const session = named.extend({
  cwd: z.string().optional(),
  availability: z.string().optional(),
  source: id.optional(),
});
const description = named.extend({
  setup: z.enum(['manual', 'qr']),
  setupHint: id.optional(),
  editDisabledReason: id.optional(),
  bindingHint: id.optional(),
  webAuth: z.boolean().optional(),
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
  'update.health': result(
    z.strictObject({ pid: z.int().positive(), executable: id, version: id, standby: z.boolean() }),
  ),
  'update.shutdown': done,
  'web.open': result(z.strictObject({ url: id })),
  'agents.list': result(named.extend({ executionHint: id.optional() }).array()),
  'agents.session.list': result(session.array()),
  'agents.session.show': result(session),
  'channel.list': result(description.array()),
  'channel.robot.list': result(robot.array()),
  'channel.robot.show': result(robot),
  'channel.robot.add': result(step),
  'channel.robot.validate': done,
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
