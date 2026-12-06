import { afterEach, expect, it, vi } from 'vitest';
import { openStore } from '../../infrastructure/sqlite/store.js';
import { feishuPort } from './adapter.js';
import { WSClient } from './sdk.js';
import { assemble } from '../../bootstrap/registry.js';

const secret = { appKey: 'cli_0123456789abcdef', appSecret: 'secret' };
const frame = {
  headers: Object.entries({ type: 'event', message_id: 'id', sum: '1', seq: '0' }).map(
    ([key, value]) => ({ key, value }),
  ),
  payload: Buffer.from(
    JSON.stringify({
      schema: '2.0',
      header: { event_type: 'im.message.receive_v1', app_id: secret.appKey },
      event: {
        sender: { sender_id: { open_id: 'ou_user' }, sender_type: 'user' },
        message: {
          message_id: 'om_one',
          chat_type: 'group',
          chat_id: 'oc_one',
          message_type: 'text',
          mentions: [{ id: { open_id: 'ou_bot' }, key: '@_user_1' }],
          content: '{"text":"@_user_1 hello"}',
        },
      },
    }),
  ),
};

// Substitute the network boundary only. Exercise the pinned SDK's frame parser,
// event dispatcher and outgoing acknowledgement generation.
interface Socket {
  onReady(): void;
  onReconnected(): void;
  onReconnecting(): void;
  onError(e: Error): void;
  close(): void;
  handleEventData(data: typeof frame): Promise<void>;
  sendMessage(data: typeof frame): void;
}
function harness() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      Response.json(
        url.endsWith('/info')
          ? { code: 0, bot: { open_id: 'ou_bot', app_name: '助手' } }
          : { code: 0, tenant_access_token: 'tenant', expire: 7200 },
      ),
    ),
  );
  const started = Promise.withResolvers<Socket>();
  vi.spyOn(WSClient.prototype, 'start').mockImplementation(async function (
    this: WSClient,
    { eventDispatcher },
  ) {
    Object.assign(this, { eventDispatcher });
    started.resolve(this as unknown as Socket);
  });
  const wake = vi.fn();
  const connection = feishuPort().connection('robot', secret, wake);
  return { wake, connection, started: started.promise };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('restarts a terminally failed connection without stopping the bridge', async () => {
  harness();
  const sockets: Socket[] = [];
  vi.spyOn(WSClient.prototype, 'start').mockImplementation(async function (this: WSClient) {
    const socket = this as unknown as Socket;
    sockets.push(socket);
    socket.onReady();
  });
  const store = openStore(':memory:');
  const runtime = assemble({
    store,
    credentials: store.credentials,
    agent: { listSessions: async () => [] },
    openWeb: async () => new URL('http://localhost'),
  });
  try {
    await runtime.handle({
      command: 'saveRobot',
      robot: { name: 'test', channelId: 'feishu', fields: secret },
    });
    await runtime.handle({ command: 'start' });
    sockets[0].onError(new Error());
    expect(await runtime.handle({ command: 'status' })).toMatchObject({
      data: { robots: [{ status: 'error' }] },
    });
    expect(await runtime.handle({ command: 'start' })).toMatchObject({
      data: { robots: [{ status: 'connected' }] },
    });
    expect(sockets).toHaveLength(2);
  } finally {
    await runtime.stop();
    store.close();
  }
});

it('validates the SDK app id format and isolates account identity from credential rotation', () => {
  const port = feishuPort();
  expect(port.publicId(secret)).toBe(secret.appKey);
  expect(port.account(secret)).toBe(port.account({ ...secret, appSecret: 'new' }));
  expect(() => port.validate({ ...secret, appKey: 'ding123' })).toThrow();
  expect(() => port.validate({ ...secret, appSecret: ' ' })).toThrow();
  expect(port.publicError(new Error('secret'))).not.toContain('secret');
});

it('closes on a real SDK discovery failure without logging the response', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ code: 0, tenant_access_token: 'token' }))
    .mockResolvedValueOnce(Response.json({ code: 0, bot: { open_id: 'ou_bot' } }))
    .mockResolvedValueOnce(Response.json({ code: 123, msg: secret.appSecret }));
  vi.stubGlobal('fetch', fetch);
  const logs = (['error', 'info', 'debug', 'warn', 'log'] as const).map(key =>
    vi.spyOn(console, key),
  );
  const connection = feishuPort().connection('robot', secret);
  try {
    await expect(connection.connect(vi.fn())).rejects.toThrow(/^飞书连接失败/);
    expect(connection.connected).toBe(false);
    expect(fetch.mock.calls.at(-1)).toMatchObject([
      'https://open.feishu.cn/callback/ws/endpoint',
      {
        body: JSON.stringify({ AppID: secret.appKey, AppSecret: secret.appSecret }),
        redirect: 'error',
      },
    ]);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  } finally {
    await connection.disconnect();
  }
});

it('waits for readiness, wakes on reconnect, and invalidates all callbacks on close', async () => {
  const { wake, connection, started } = harness();
  const accept = vi.fn();
  const pending = connection.connect(accept);
  const ws = await started;
  expect(connection.connected).toBe(false);
  ws.onReady();
  await pending;
  expect(connection.connected).toBe(true);
  ws.onReconnecting();
  expect(connection.connected).toBe(false);
  ws.onReconnected();
  expect(connection.connected).toBe(true);
  const close = vi.spyOn(ws, 'close');
  await connection.disconnect();
  ws.onReady();
  await ws.handleEventData(frame);
  expect(accept).not.toHaveBeenCalled();
  expect(wake).toHaveBeenCalledTimes(2);
  expect(connection.connected).toBe(false);
  expect(close).toHaveBeenCalledWith({ force: true });
});

it.each(['timeout', 'error', 'cancel'])(
  'releases the client after a connection %s',
  async reason => {
    vi.useFakeTimers();
    const { connection, started, wake } = harness();
    const pending = expect(connection.connect(vi.fn())).rejects.toThrow(/^飞书连接失败/);
    const ws = await started;
    const close = vi.spyOn(ws, 'close');
    if (reason === 'timeout') vi.advanceTimersByTime(30_000);
    if (reason === 'error') ws.onError(new Error(secret.appSecret));
    if (reason === 'cancel') await connection.disconnect();
    await pending;
    ws.onReady();
    expect(connection.connected).toBe(false);
    expect(wake).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  },
);

it('SDK waits for storage, rejects failed acceptance and confirms redelivery only after commit', async () => {
  const { connection, started } = harness();
  const store = openStore(':memory:');
  const binding = store.bindSession(
    'robot',
    { agent: 'codex', sessionId: 'original', cwd: '/work' },
    'desktop-queue',
  );
  const gate = Promise.withResolvers<void>();
  let failed = true;
  const pending = connection.connect(async message => {
    await gate.promise;
    if (failed) throw new Error('transaction failed');
    store.accept(message);
  });
  try {
    const ws = await started;
    ws.onReady();
    await pending;
    const codes: number[] = [];
    vi.spyOn(ws, 'sendMessage').mockImplementation(data => {
      codes.push(JSON.parse(Buffer.from(data.payload).toString()).code);
    });
    const first = ws.handleEventData(frame);
    await new Promise(resolve => setImmediate(resolve));
    expect(codes).toEqual([]);
    gate.resolve();
    await first;
    failed = false;
    await ws.handleEventData(frame);
    await ws.handleEventData(frame);
    expect(codes).toEqual([500, 200, 200]);
    expect(store.listRobotMessages(binding.id).items.map(item => item.text)).toEqual(['hello']);
  } finally {
    await connection.disconnect();
    store.close();
  }
});
