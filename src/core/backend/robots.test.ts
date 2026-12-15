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
