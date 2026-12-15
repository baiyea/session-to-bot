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
