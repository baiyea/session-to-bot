import { startDaemon } from '../main.js';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { mkdtempSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { startControlServer } from './server.js';
import { controlPaths, requestControl, exchange } from './client.js';
const paths = () => controlPaths(mkdtempSync(join(tmpdir(), 'stb-ipc-')));
it('validates without saving, enforces account identity and only exposes the public app id', async () => {
  const p = paths();
  const start = vi.fn(async ({ key, secret, name }) => {
    if (secret === 'invalid') throw Error(secret);
    return { state: 'success', robot: { account: key, name, credentials: { key, secret } } };
  });
  const channel = {
    description: { setup: 'manual', fields: [{ key: 'key' }] },
    schema: z.strictObject({ key: z.string().trim(), secret: z.string(), name: z.string() }),
    publicAppId: robot => robot.credentials.key,
    auth: { start },
  };
  const daemon = await startDaemon(p, new Map([['fake', channel]]), new Map());
  const input = { key: 'app', secret: 'private', name: 'test' };
  const setup = { platform: 'fake', input };
  const validate = (data = setup) => exchange({ command: 'channel.robot.validate', data }, p);
  const list = () => exchange({ command: 'channel.robot.list' }, p);
  try {
    expect(await validate()).toEqual({ ok: true, data: null });
    expect(await list()).toEqual({ ok: true, data: [] });
    const failure = await validate({ ...setup, input: { ...input, secret: 'invalid' } });
    expect(failure).toMatchObject({ ok: false, code: 'control_failed' });
    expect(JSON.stringify(failure)).not.toContain('invalid');
    const add = { command: 'channel.robot.add', data: setup };
    const result = await exchange(add, p);
    const robot = {
      id: expect.any(String),
      channelId: 'fake',
      appId: 'app',
      name: 'test',
      status: 'stopped',
    };
    expect(result).toEqual({ ok: true, data: { state: 'success', robot } });
    expect(await list()).toEqual({ ok: true, data: [robot] });
    const robotId = result.data.robot.id;
    expect(
      await validate({ ...setup, input: { ...input, key: ' app ', name: 'other' } }),
    ).toMatchObject({ code: 'duplicate' });
    expect(await exchange(add, p)).toMatchObject({ code: 'duplicate' });
    expect(await validate({ ...setup, robotId, input: { ...input, key: 'other' } })).toMatchObject({
      code: 'account_changed',
    });
    channel.description.setup = 'qr';
    expect(await validate({ ...setup, robotId, input: { ...input, name: 'edited' } })).toEqual({
      ok: true,
      data: null,
    });
    channel.description.fields = [];
    start.mockClear();
    expect(await validate()).toMatchObject({ code: 'invalid_input' });
    expect(start).not.toHaveBeenCalled();
    expect(await list()).toEqual({ ok: true, data: [robot] });
  } finally {
    await daemon.shutdown();
    rmSync(p.directory, { recursive: true, force: true });
  }
});
it('rejects unauthenticated and malformed inputs before dispatch', async () => {
  const p = paths(),
    handler = vi.fn();
  const server = await startControlServer(handler, p);
  try {
    const response = await new Promise((ok, fail) => {
      const socket = createConnection(p.socket);
      socket
        .on('error', fail)
        .on('connect', () => socket.write('{}\n'))
        .on('data', chunk => ok(JSON.parse(String(chunk))));
    });
    expect(response).toMatchObject({ code: 'unauthorized' });
    expect(await exchange({ command: 'channel.bind' }, p)).toMatchObject({
      code: 'invalid_request',
    });
    expect(await exchange({ command: 'unknown' }, p)).toMatchObject({ code: 'invalid_request' });
    expect(handler).not.toHaveBeenCalled();
  } finally {
    await server.close();
  }
});
it('never retries a submitted write on application unavailability', async () => {
  const p = paths();
  const handler = vi.fn(async () => ({
    ok: false,
    code: 'unavailable',
    message: 'already submitted',
  }));
  const server = await startControlServer(handler, p);
  try {
    expect((await requestControl({ command: 'start' }, p)).ok).toBe(false);
    expect(handler).toHaveBeenCalledOnce();
  } finally {
    await server.close();
  }
});
it('uses one management process on concurrent cold launch and never starts it for status', async () => {
  const p = paths();
  const launch = vi.fn(async paths => {
    await startDaemon(paths);
  });
  const status = () => requestControl({ command: 'status' }, p);
  for (const command of ['status', 'stop', 'daemon.shutdown'])
    expect(await requestControl({ command }, p)).toMatchObject({
      ok: true,
      data: { running: false, pid: null },
    });
  try {
    const results = await Promise.all(
      ['agents.list', 'channel.list', 'channel.robot.list'].map(command =>
        requestControl({ command }, p, launch),
      ),
    );
    expect(results.every(r => r.ok)).toBe(true);
    expect(launch).toHaveBeenCalledOnce();
    const first = await status();
    expect(first).toMatchObject({ ok: true, data: { running: false, pid: expect.any(Number) } });
    expect(await requestControl({ command: 'start' }, p)).toMatchObject({
      data: { running: true, pid: first.data.pid },
    });
    expect(await requestControl({ command: 'stop' }, p)).toEqual(first);
  } finally {
    await requestControl({ command: 'daemon.shutdown' }, p);
  }
}, 20000);
import { createServer } from 'node:net';
import { writeFileSync } from 'node:fs';
import { proof, frames } from './client.js';
it('never relaunches or retries after a write drops mid-flight', async () => {
  const p = paths(),
    key = '1'.repeat(64),
    challenge = '2'.repeat(64),
    launch = vi.fn();
  writeFileSync(p.keyFile, key);
  let count = 0;
  const server = createServer(async socket => {
    const read = frames(socket);
    const { nonce } = await read();
    socket.write(JSON.stringify({ challenge, proof: proof(key, 'server', nonce) }) + '\n');
    await read();
    count++;
    socket.destroy();
  });
  await new Promise(resolve => server.listen(p.socket, resolve));
  try {
    expect(await requestControl({ command: 'start' }, p, launch)).toMatchObject({ ok: false });
    expect(count).toBe(1);
    expect(launch).not.toHaveBeenCalled();
  } finally {
    server.close();
  }
});

const token = 'a'.repeat(64);
const maintenance = { command: 'update.shutdown', data: { token } };
function guard(p: ReturnType<typeof paths>) {
  writeFileSync(
    p.updateGuard,
    JSON.stringify({ token, executable: realpathSync.native(process.execPath) }),
  );
}

it('defers installation until the in-flight agent, reply and history writes settle', async () => {
  const p = paths();
  const reply = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<{ success: true; text: string }>();
  const agent = { sendMessage: vi.fn(() => answer.promise) };
  const sendMessage = vi.fn(() => reply.promise);
  let receive;
  const connection = {
    connect: async () => {},
    disconnect: vi.fn(async () => {}),
    isConnected: () => true,
    sendMessage,
  };
  const channel = {
    create: (_, listener) => {
      receive = listener;
      return connection;
    },
  };
  writeFileSync(
    join(p.directory, '.session-to-bot.config.json'),
    JSON.stringify({
      robots: [{ id: 'r', channelId: 'fake', name: 'bot', credentials: {}, account: 'account' }],
      bindings: [{ id: 'b', robotId: 'r', agent: 'agent', sessionId: 's' }],
      channelState: {},
    }),
  );
  const daemon = await startDaemon(p, new Map([['fake', channel]]), new Map([['agent', agent]]));
  try {
    expect((await exchange({ command: 'start' }, p)).ok).toBe(true);
    receive({ chat: { robotId: 'r', chatId: 'c' }, text: 'test', messageId: '1', replyTarget: {} });
    expect(agent.sendMessage).toHaveBeenCalledOnce();
    expect(await exchange(maintenance, p)).toMatchObject({ code: 'unauthorized' });
    guard(p);
    expect(await exchange(maintenance, p)).toMatchObject({ code: 'busy' });
    answer.resolve({ success: true, text: 'ok' });
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(await exchange(maintenance, p)).toMatchObject({ code: 'busy' });
    expect(connection.disconnect).not.toHaveBeenCalled();
    reply.resolve();
    await vi.waitFor(async () =>
      expect(
        await exchange({ command: 'channel.message.list', data: { robotId: 'r' } }, p),
      ).toMatchObject({ data: { items: [{ text: 'test' }] } }),
    );
    expect(await exchange(maintenance, p)).toEqual({ ok: true, data: null });
    await vi.waitFor(() => expect(connection.disconnect).toHaveBeenCalledOnce());
  } finally {
    await daemon.shutdown();
    rmSync(p.directory, { recursive: true, force: true });
  }
});
it('keeps the candidate offline and checks an empty profile without initializing config', async () => {
  const p = paths();
  const launch = vi.fn();
  expect(await requestControl(maintenance, p, launch)).toMatchObject({ code: 'unavailable' });
  expect(launch).not.toHaveBeenCalled();
  guard(p);
  await expect(startDaemon(p)).rejects.toThrow('正在安装更新');
  vi.stubEnv('SESSION_TO_BOT_UPGRADE_TOKEN', token);
  try {
    const daemon = await startDaemon(p);
    try {
      expect(await exchange({ command: 'update.health', data: { token } }, p)).toMatchObject({
        ok: true,
        data: { standby: true, pid: process.pid },
      });
      expect(await exchange({ command: 'start' }, p)).toMatchObject({ code: 'maintenance' });
      expect(
        await exchange({ command: 'update.shutdown', data: { token: 'b'.repeat(64) } }, p),
      ).toMatchObject({ code: 'unauthorized' });
      expect(existsSync(join(p.directory, '.session-to-bot.config.json'))).toBe(false);
    } finally {
      await daemon.shutdown();
    }
    writeFileSync(join(p.directory, '.session-to-bot.config.json'), '{bad');
    vi.stubEnv('SESSION_TO_BOT_UPGRADE_TOKEN', token);
    await expect(startDaemon(p)).rejects.toThrow('无法读取配置');
  } finally {
    vi.unstubAllEnvs();
    rmSync(p.directory, { recursive: true, force: true });
  }
});
