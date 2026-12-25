import { expect, it, vi } from 'vitest';
import { openConfig } from './storage/config.js';
import { robots } from './robots.js';
import { bindings } from './bind.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
it('separates setup, test, binding and connection lifetime', async () => {
  const store = await openConfig(mkdtempSync(join(tmpdir(), 'stb-')));
  const connect = vi.fn(),
    disconnect = vi.fn(async () => {}),
    test = vi.fn();
  const channel = {
    description: { id: 'fake', name: 'Fake', setup: 'manual', fields: [] },
    schema: z.strictObject({ account: z.string() }),
    auth: {
      start: async ({ account }) => ({
        state: 'success',
        robot: { account, name: 'bot', credentials: { secret: 's' } },
      }),
    },
    test,
    create: () => ({ connect, disconnect, isConnected: () => true }),
  };
  const channels = new Map([['fake', channel]]);
  const r = robots(store, channels, () => {});
  const b = bindings(
    store,
    channels,
    new Map([['a', { getSession: async id => ({ id }) }]]),
    r.sync,
  );
  try {
    await expect(r.setup({ platform: 'fake' })).rejects.toThrow();
    expect(r.list()).toEqual([]);
    const result = await r.setup({ platform: 'fake', input: { account: 'x' } });
    expect(JSON.stringify(result)).not.toContain('secret');
    const robotId = result.robot.id;
    await r.test(robotId);
    expect(test).toHaveBeenCalledOnce();
    await expect(r.setup({ platform: 'fake', robotId, input: { account: 'y' } })).rejects.toThrow();
    await r.setup({ platform: 'fake', robotId, input: { account: 'x' } });
    const input = { robotId, agent: 'a', sessionId: 's' };
    const first = await b.bind(input);
    expect(connect).not.toHaveBeenCalled();
    await r.setRunning(true);
    expect(await b.bind(input)).toEqual(first);
    expect(connect).toHaveBeenCalledOnce();
    await b.unbind({ robotId });
    expect(disconnect).toHaveBeenCalledOnce();
    await b.bind(input);
    await expect(b.unbind({ robotId, bindingId: first.id })).rejects.toMatchObject({
      code: 'binding_changed',
    });
    await r.remove(robotId);
    expect(store.readConfig().bindings).toEqual([]);
    expect(r.list()).toEqual([]);
  } finally {
    await store.close();
  }
});
it('invalidates replies across transport reconnect and retains a saved binding on connection failure', async () => {
  const store = await openConfig(mkdtempSync(join(tmpdir(), 'stb-')));
  try {
    const binding = { id: 'b', robotId: 'r', agent: 'a', sessionId: 's' };
    await store.updateConfig(c => {
      c.robots.push({ id: 'r', name: 'r', account: 'x', credentials: {}, channelId: 'fake' });
      c.bindings.push(binding);
    });
    let generation = 0,
      accept;
    const connect = vi.fn(async () => {}).mockRejectedValueOnce(Error('offline'));
    const create = vi.fn((_, receive) => {
      accept = receive;
      return {
        connect,
        disconnect: async () => {},
        generation: () => generation,
        isConnected: () => true,
      };
    });
    const receive = vi.fn();
    const registry = robots(store, new Map([['fake', { create }]]), receive);
    await registry.setRunning(true);
    expect(registry.show('r').status).toBe('error');
    expect(store.readConfig().bindings).toEqual([binding]);
    await registry.setRunning(true);
    expect(registry.show('r').status).toBe('connected');
    accept({ chat: { robotId: 'r' } });
    const [source] = receive.mock.calls[0];
    expect(source.current()).toBe(true);
    generation++;
    expect(source.current()).toBe(false);
    accept({ chat: { robotId: 'r' } });
    expect(receive.mock.calls[1][0].current()).toBe(true);
    await registry.setRunning(false);
    expect(receive.mock.calls[1][0].current()).toBe(false);
  } finally {
    await store.close();
  }
});

it('rejects changes to a create-only channel before authorizing', async () => {
  const store = await openConfig(mkdtempSync(join(tmpdir(), 'stb-')));
  try {
    const robot = { id: 'r', name: 'Demo', account: 'x', credentials: {}, channelId: 'fake' };
    const binding = { id: 'b', robotId: robot.id, agent: 'a', sessionId: 's' };
    await store.updateConfig(c => {
      c.robots.push(robot);
      c.bindings.push(binding);
    });
    const start = vi.fn();
    const registry = robots(
      store,
      new Map([['fake', { description: { editDisabledReason: 'Create only' }, auth: { start } }]]),
      () => {},
    );
    const update = { platform: 'fake', robotId: robot.id };
    await expect(registry.setup(update)).rejects.toMatchObject({ code: 'not_supported' });
    await expect(registry.validate(update)).rejects.toMatchObject({ code: 'not_supported' });
    expect(start).not.toHaveBeenCalled();
    expect(store.readConfig()).toMatchObject({ robots: [robot], bindings: [binding] });
  } finally {
    await store.close();
  }
});

it('retries only the local save after QR confirmation, then consumes the receipt', async () => {
  let fail = false;
  const store = await openConfig(mkdtempSync(join(tmpdir(), 'stb-')), () => {
    if (fail) throw Error('write failed');
  });
  const auth = {
    start: async () => ({
      state: 'waiting',
      id: 'ticket',
      url: 'https://example.invalid',
      expiresAt: Date.now() + 30000,
    }),
    status: vi.fn(async () => ({
      state: 'success',
      robot: { name: 'bot', account: 'app', credentials: { secret: 'private' } },
    })),
  };
  const r = robots(store, new Map([['fake', { schema: z.strictObject({}), auth }]]), () => {});
  try {
    await r.setup({ platform: 'fake' });
    fail = true;
    await expect(r.step('ticket')).rejects.toMatchObject({ code: 'config_write_failed' });
    expect(r.list()).toEqual([]);
    fail = false;
    expect(await r.step('ticket')).toMatchObject({ state: 'success' });
    expect(auth.status).toHaveBeenCalledOnce();
    await expect(r.step('ticket')).rejects.toMatchObject({ code: 'expired' });
    expect(r.list()).toHaveLength(1);
  } finally {
    await store.close();
  }
});
