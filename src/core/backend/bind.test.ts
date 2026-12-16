import { expect, it, vi } from 'vitest';
import { openConfig } from './storage/config.js';
import { bindings } from './bind.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('serializes two-way conflicts and keeps the same binding stable', async () => {
  const store = await openConfig(mkdtempSync(join(tmpdir(), 'stb-')));
  try {
    await store.updateConfig(c => {
      c.robots = ['r', 'q'].map(id => ({
        id,
        account: id,
        name: id,
        credentials: {},
        channelId: 'fake',
      }));
    });
    const { bind } = bindings(
      store,
      new Map([['fake', {}]]),
      new Map([['a', { getSession: async id => ({ id }) }]]),
      vi.fn(),
    );
    const input = { agent: 'a', sessionId: 's', robotId: 'r' };
    const results = await Promise.allSettled([bind(input), bind({ ...input, robotId: 'q' })]);
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const [saved] = store.readConfig().bindings;
    expect(await bind({ ...input, robotId: saved.robotId })).toEqual(saved);
    await expect(bind({ ...input, robotId: saved.robotId, sessionId: 'z' })).rejects.toMatchObject({
      code: 'binding_conflict',
    });
  } finally {
    await store.close();
  }
});
it('checks the confirmed directory and availability before creating a binding', async () => {
  const store = await openConfig(mkdtempSync(join(tmpdir(), 'stb-')));
  try {
    await store.updateConfig(c => {
      c.robots.push({ id: 'r', account: 'a', name: 'r', credentials: {}, channelId: 'fake' });
    });
    const session = { id: 's', name: 'session', cwd: '/new', availability: 'busy' };
    const { bind } = bindings(
      store,
      new Map([['fake', {}]]),
      new Map([['a', { getSession: async () => session }]]),
      vi.fn(),
    );
    const input = { robotId: 'r', agent: 'a', sessionId: 's' };
    for (const expectedCwd of ['/old', ''])
      await expect(bind({ ...input, expectedCwd })).rejects.toMatchObject({ code: 'cwd_changed' });
    const checked = { ...input, expectedCwd: session.cwd };
    await expect(bind(checked)).rejects.toMatchObject({ code: 'session_unavailable' });
    expect(store.readConfig().bindings).toEqual([]);
    session.availability = 'available';
    const binding = await bind(checked);
    expect(binding).toEqual({ ...input, id: expect.any(String) });
    session.availability = 'busy';
    expect(await bind(checked)).toEqual(binding);
  } finally {
    await store.close();
  }
});
