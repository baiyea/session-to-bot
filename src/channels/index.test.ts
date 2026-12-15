import { expect, it, vi } from 'vitest';
import { channels } from './index.js';
import { qrAuth } from './qr.js';
import { z } from 'zod';
vi.mock('./feishu/sdk.js', () => {
  throw Error('eager sdk');
});
it('registers manually and rejects duplicates without loading SDK', async () => {
  const fake = {
    description: { id: 'dummy', name: 'Demo', setup: 'manual', fields: [] },
    schema: z.object({}),
    test: vi.fn(),
  };
  expect(() => channels([fake, fake])).toThrow();
  await channels([fake]).get('dummy')!.test({});
  expect(fake.test).toHaveBeenCalledOnce();
  expect(
    channels()
      .get('dingtalk')
      ?.description.fields.find(f => f.key === 'appSecret')?.sensitive,
  ).toBe(true);
});
it('keeps tickets private and discards cancelled and expired results', async () => {
  const begin = async () => ({
    verificationUrl: 'https://example.com',
    deviceCode: 'private',
    expiresAt: Date.now() + 2000,
    intervalMs: 1,
  });
  const auth = qrAuth(
    { begin, waitForRobot: async () => ({ token: 'private' }) },
    async credentials => ({ credentials, name: 'demo', account: 'a' }),
  );
  const first = await auth.start();
  expect(JSON.stringify(first)).not.toContain('private');
  await auth.cancel(first.id);
  expect((await auth.status(first.id)).state).toBe('expired');
  const next = await auth.start();
  await vi.waitFor(async () => expect((await auth.status(next.id)).state).toBe('success'));
});
it('validates app credentials and keeps concurrent targets independent', async () => {
  const c = channels().get('dingtalk')!;
  expect(c.schema.safeParse({ appKey: 'a' }).success).toBe(false);
  const targets: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, o) => {
      const data = JSON.parse(o.body);
      if (data.openConversationId) targets.push(data.openConversationId);
      return Response.json({ accessToken: 't', expireIn: 3600, processQueryKey: 'ok' });
    }),
  );
  try {
    const conn = c.create({ id: 'r', credentials: { appKey: 'k', appSecret: 's' } }, () => {});
    const sent = vi.fn();
    await Promise.all(
      ['a', 'b'].map(id =>
        conn.sendMessage({ type: 'group', id, isCurrent: () => true, onSent: sent }, id),
      ),
    );
    expect(targets.sort()).toEqual(['a', 'b']);
    expect(sent).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
