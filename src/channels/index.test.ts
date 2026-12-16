import { expect, it, vi } from 'vitest';
import { channels } from './index.js';
import { weixin } from './weixin/index.js';
import { qrAuth } from './qr.js';
import { z } from 'zod';
vi.mock('./feishu/sdk.js', () => {
  throw Error('eager sdk');
});
it('exposes application IDs and web authorization only for supporting channels', () => {
  const registry = channels();
  const appKey = 'cli_0123456789abcdef';
  const robot = { credentials: { appKey, appSecret: 'private' } };
  expect(registry.get('dingtalk')!.publicAppId!(robot)).toBe(appKey);
  expect(registry.get('feishu')!.publicAppId!(robot)).toBe(appKey);
  expect(registry.get('feishu')!.description.webAuth).toBe(true);
  expect(weixin().publicAppId).toBeUndefined();
  expect(weixin().description.webAuth).toBeUndefined();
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
it('does not consume a pending PIN on invalid input', async () => {
  const gate = Promise.withResolvers();
  const auth = qrAuth(
    {
      begin: async () => ({
        verificationUrl: 'https://example.com',
        deviceCode: 'secret',
        intervalMs: 1,
        expiresAt: Date.now() + 5000,
      }),
      waitForRobot: async (_ticket, _signal, notify) => {
        notify({ state: 'pin_required' });
        return gate.promise;
      },
      submitPin: (_, value) => {
        if (value !== '012') throw Error('invalid');
        gate.resolve({});
      },
    },
    async () => ({ account: 'x', name: 'test', credentials: {} }),
  );
  const { id } = await auth.start();
  await expect(auth.submitPin(id, 'bad')).rejects.toThrow();
  expect((await auth.status(id)).state).toBe('pin_required');
  await auth.submitPin(id, '012');
  await vi.waitFor(async () => expect((await auth.status(id)).state).toBe('success'));
});
