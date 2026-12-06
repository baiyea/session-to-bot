import { expect, it, vi } from 'vitest';
import { assemble } from './registry.js';
import { openStore } from '../infrastructure/sqlite/store.js';
import { weixinPort } from '../channels/weixin/adapter.js';
import type { SessionWorkspace } from '../core/models.js';

const options = {
  agent: { listSessions: async () => [] },
  openWeb: async () => new URL('http://localhost'),
};

it.each([undefined, false, true])(
  'gates the Weixin provider on explicit opt-in (%s)',
  async enabled => {
    const store = openStore(':memory:');
    const runtime = assemble({
      ...options,
      store,
      credentials: store.credentials,
      weixinEnabled: enabled,
    });
    try {
      expect(await runtime.handle({ command: 'status' })).toMatchObject({
        data: {
          channels: [
            { id: 'dingtalk' },
            { id: 'feishu' },
            ...(enabled ? [{ id: 'weixin', setup: 'qr' }] : []),
          ],
        },
      });
    } finally {
      await runtime.stop();
      store.close();
    }
  },
);

it('staged QR authorization cannot be reused under another app ID after restart and may be discarded', async () => {
  const store = openStore(':memory:');
  const key = { agent: 'codex', sessionId: 'original' };
  const cwd = process.cwd();
  const reserved = store.reserveRegistration(key, 'weixin', true);
  store.setRegistrationCwd(reserved, cwd);
  store.credentials.write(reserved, {
    appId: 'first',
    userId: 'owner',
    botId: 'bot-id',
    token: 'access',
    baseUrl: 'https://ilinkai.weixin.qq.com',
  });
  const runtime = assemble({
    ...options,
    agent: { listSessions: async () => [{ ...key, cwd, title: 'test' }] },
    store,
    credentials: store.credentials,
    weixinEnabled: true,
  });
  try {
    const workspace = await runtime.handle({ command: 'getSessionWorkspace', key });
    if (!workspace.ok) throw new Error(workspace.message);
    const id = (workspace.data as SessionWorkspace).provisioning!.id;
    await runtime.handle({ command: 'retryProvisioning', id, expectedCwd: cwd });
    await vi.waitFor(async () =>
      expect(await runtime.handle({ command: 'provisioningStatus', id })).toMatchObject({
        data: { state: 'failed' },
      }),
    );
    expect(store.listRobots()).toEqual([]);
    expect(store.listSessionBindings()).toEqual([]);
    await runtime.handle({ command: 'discardProvisioning', id });
    expect(store.pendingRegistrationId(key)).toBeUndefined();
    expect(store.credentials.read(reserved)).toBeNull();
  } finally {
    await runtime.stop();
    store.close();
  }
});

it('offline runtime uses the next owner context only for unsent parts; ret=-2 is never replayed', async () => {
  const store = openStore(':memory:');
  const secret = {
    appId: 'bot',
    botId: 'bot-id',
    userId: 'owner',
    token: 'access',
    baseUrl: 'https://ilinkai.weixin.qq.com',
  };
  store.addRobot(
    { id: 'r', name: '微信', channelId: 'weixin' },
    weixinPort(store.cursors).account(secret),
    secret,
  );
  const binding = store.bindSession(
    'r',
    { agent: 'claude', sessionId: 's', cwd: process.cwd() },
    'claude-resume',
  );
  const a = '甲'.repeat(1000),
    b = '乙'.repeat(1000);
  const execute = vi.fn(async (_: unknown, text: string) => ({
    status: 'completed' as const,
    text: text === '1' ? a + b + 'c' : text,
  }));
  const runtime = assemble({
    ...options,
    weixinEnabled: true,
    store,
    credentials: store.credentials,
    claude: { listSessions: async () => [], execute },
  });
  const sent: Array<[string, string, string]> = [];
  let push: ((value: Response) => void) | undefined;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/getupdates'))
      return new Promise<Response>((resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new Error('abort')), { once: true });
        push = resolve;
      });
    if (!url.endsWith('/sendmessage')) throw new Error('unexpected endpoint');
    const { msg } = JSON.parse(String(init.body));
    const text = msg.item_list[0].text_item.text;
    sent.push([text, msg.to_user_id, msg.context_token]);
    if (text === a) vi.setSystemTime(Date.now() + 86_400_000);
    if (text === b) return Response.json({ ret: -2, message_id: '99' });
    return new Response('{"message_id":18446744073709551615}');
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  async function event(n: number, owner = 'owner') {
    await vi.waitFor(() => expect(push).toBeDefined());
    push!(
      Response.json({
        ret: 0,
        get_updates_buf: 'c' + n,
        msgs: [
          {
            message_id: n,
            from_user_id: owner,
            to_user_id: 'bot-id',
            create_time_ms: Date.now(),
            message_type: 1,
            message_state: 2,
            context_token: 'ctx' + n,
            item_list: [{ type: 1, text_item: { text: String(n) } }],
          },
        ],
      }),
    );
    push = undefined;
    await vi.waitFor(() => expect(store.cursors.read('r')).toBe('c' + n));
  }
  try {
    const start = runtime.handle({ command: 'start' });
    await event(1);
    await start;
    await vi.waitFor(() => expect(store.deliveryStatus('r', '1')).toBe('reply_waiting'));
    await event(2, 'other');
    await event(1);
    expect(sent).toHaveLength(1);
    await event(3);
    await vi.waitFor(() => expect(store.deliveryStatus('r', '3')).toBe('completed'));
    await event(4);
    await vi.waitFor(() => expect(store.deliveryStatus('r', '4')).toBe('completed'));
    expect(sent).toEqual([
      [a, 'owner', 'ctx1'],
      [b, 'owner', 'ctx3'],
      ['3', 'owner', 'ctx3'],
      ['c', 'owner', 'ctx4'],
      ['4', 'owner', 'ctx4'],
    ]);
    expect(execute).toHaveBeenCalledTimes(3);
    expect(store.listRobotMessages(binding.id).items.find(m => m.text === a)?.deliveryState).toBe(
      'submitted',
    );
    expect(store.listRobotMessages(binding.id).items.find(m => m.text === b)?.deliveryState).toBe(
      'unknown',
    );
  } finally {
    await runtime.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    store.close();
  }
});
