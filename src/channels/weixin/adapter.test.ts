import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RegistrationExpired } from '../../lib/identity.js';
import { weixinPort } from './adapter.js';

const baseUrl = 'https://ilinkai.weixin.qq.com';
const secret = {
  appId: 'bot',
  userId: 'owner',
  botId: 'bot-id',
  token: 'private-token',
  baseUrl,
};
const cursor = { read: vi.fn(() => 'previous'), write: vi.fn() };
const port = () => weixinPort(cursor);
const confirmed = {
  status: 'confirmed',
  bot_token: secret.token,
  ilink_bot_id: secret.botId,
  ilink_user_id: secret.userId,
  baseurl: baseUrl + '/',
};
const ticket = () => ({
  verificationUrl: 'https://liteapp.weixin.qq.com/scan',
  deviceCode: 'lookup?=',
  intervalMs: 1,
  expiresAt: Date.now() + 60000,
});
const http = vi.fn<typeof fetch>();
const reply = (data: unknown) => http.mockResolvedValueOnce(Response.json(data));
const headers = (index: number) => new Headers(http.mock.calls[index][1]?.headers);
const body = (index: number) => JSON.parse(String(http.mock.calls[index][1]?.body));
const url = (index: number) => new URL(String(http.mock.calls[index][0]));
const closed: Array<() => Promise<void>> = [];
function connection(onFailed = vi.fn()) {
  const adapter = port().connection('r', secret, undefined, onFailed);
  closed.push(() => adapter.disconnect());
  return adapter;
}
beforeEach(() => {
  vi.clearAllMocks();
  http.mockReset().mockImplementation(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      }),
  );
  vi.stubGlobal('fetch', http);
});
afterEach(async () => {
  await Promise.all(closed.splice(0).map(close => close()));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('uses the configured app identity and fingerprints both identities without revealing them', () => {
  const p = port();
  expect(p.qrOnly).toBe(true);
  expect(p.publicId(secret)).toMatch(/^[a-f0-9]{64}$/);
  expect(p.account(secret)).toEqual(p.account({ ...secret, token: 'replacement' }));
  for (const change of [{ userId: 'other' }, { botId: 'other' }])
    expect(p.account({ ...secret, ...change })).not.toBe(p.account(secret));
  for (const baseUrl of [
    'http://ilinkai.weixin.qq.com',
    'https://ilinkai.weixin.qq.com.evil',
    'https://evil@ilinkai.weixin.qq.com',
    'https://ilinkai.weixin.qq.com/untrusted',
  ])
    expect(() => p.validate({ ...secret, baseUrl })).toThrow();
  expect(p.publicError(new Error(secret.token))).not.toContain(secret.token);
});

it('displays but cannot replay a saved QR receipt after changing app identity', () => {
  const p = port();
  const old = { ...secret, appId: 'another-app' };
  expect(p.publicId(old)).not.toBe(p.publicId(secret));
  for (const stale of [old, { ...secret, appId: undefined }]) {
    expect(() => p.validate(stale)).toThrow();
    expect(() => p.account(stale)).toThrow();
    expect(() => p.connection('r', stale)).toThrow();
  }
  expect(http).not.toHaveBeenCalled();
});

it('shows only the QR URL and submits a requested PIN once, on the correct ticket', async () => {
  const provider = port().provisioner!;
  const signal = new AbortController().signal;
  const qr = ticket();
  reply({ qrcode: qr.deviceCode, qrcode_img_content: qr.verificationUrl });
  const got = await provider.begin(signal);
  expect(got).toMatchObject({ verificationUrl: qr.verificationUrl, deviceCode: qr.deviceCode });
  expect(url(0).href).toBe(baseUrl + '/ilink/bot/get_bot_qrcode?bot_type=3');
  expect(body(0)).toEqual({ local_token_list: [] });
  expect(headers(0).get('Authorization')).toBeNull();
  expect(headers(0).get('iLink-App-Id')).toBe('bot');
  expect(headers(0).get('iLink-App-ClientVersion')).toBe('132106');
  expect(http.mock.calls[0][1]?.redirect).toBe('error');
  reply({ status: 'confirmed_but_need_verifycode' });
  reply({ status: 'scaned' });
  reply(confirmed);
  got.intervalMs = 1;
  const seen: string[] = [];
  const result = await provider.waitForRobot(got, signal, ({ state }) => {
    seen.push(state);
    if (state !== 'pin_required') return;
    expect(() => provider.submitPin!(qr, '0123')).toThrow();
    expect(() => provider.submitPin!(got, '12a')).toThrow();
    provider.submitPin!(got, '0123');
    expect(() => provider.submitPin!(got, '0123')).toThrow();
  });
  expect(result).toEqual(secret);
  expect(seen).toContain('pin_required');
  expect(url(2).searchParams.get('qrcode')).toBe(qr.deviceCode);
  expect(url(2).searchParams.get('verify_code')).toBe('0123');
  expect(url(3).searchParams.has('verify_code')).toBe(false);
  expect(headers(2).has('AuthorizationType')).toBe(false);
});

it.each([
  { status: 'scaned_but_redirect', redirect_host: 'evil.test' },
  { ...confirmed, baseurl: 'https://evil.test' },
  { ...confirmed, ilink_user_id: '' },
  { status: 'verify_code_blocked' },
])('refuses unsafe redirects and incomplete authorization', async data => {
  reply(data);
  await expect(
    port().provisioner!.waitForRobot(ticket(), new AbortController().signal),
  ).rejects.toThrow();
  expect(http).toHaveBeenCalledOnce();
});
it('rejects unsafe QR links, expiry and cancellation during PIN entry', async () => {
  const provider = port().provisioner!;
  const stop = new AbortController();
  reply({ qrcode: 'abc', qrcode_img_content: 'javascript:alert(1)' });
  await expect(provider.begin(stop.signal)).rejects.toThrow();
  reply({ status: 'expired' });
  await expect(provider.waitForRobot(ticket(), stop.signal)).rejects.toThrow(RegistrationExpired);
  const qr = ticket();
  reply({ status: 'need_verifycode' });
  await expect(
    provider.waitForRobot(qr, stop.signal, ({ state }) => {
      if (state === 'pin_required') stop.abort();
    }),
  ).rejects.toThrow();
  expect(() => provider.submitPin!(qr, '123')).toThrow();
  expect(http).toHaveBeenCalledTimes(3);
});

const event = () => ({
  message_id: '18446744073709551615',
  create_time_ms: Date.now() - 50,
  from_user_id: 'owner',
  to_user_id: 'bot-id',
  message_type: 1,
  message_state: 2,
  context_token: 'private-context',
  item_list: [{ type: 1, text_item: { text: 'hello' } }],
});
it('accepts only owner direct text with an unrounded uint64 and advances after durable acceptance', async () => {
  const good = event();
  const ignored = [
    { from_user_id: 'outsider' },
    { to_user_id: 'elsewhere' },
    { group_id: 'group' },
    { room_id: 'room' },
    { chatroom_id: 'room' },
    { is_group: true },
    { to_user_id: undefined },
    { message_type: 2 },
    { message_state: 1 },
    { message_id: undefined },
    { message_id: '18446744073709551616' },
    { create_time_ms: undefined },
    { create_time_ms: Date.now() + 30000 },
    { create_time_ms: 42 },
    { item_list: [...good.item_list, { type: 2 }] },
    { context_token: '' },
  ];
  http.mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        ret: 0,
        msgs: [good, ...ignored.map(change => ({ ...good, ...change }))],
        get_updates_buf: 'next',
      }).replace('"18446744073709551615"', '18446744073709551615'),
    ),
  );
  const adapter = connection();
  const accepted = vi.fn(async () => {
    expect(cursor.write).not.toHaveBeenCalled();
  });
  await adapter.connect(accepted);
  await vi.waitFor(() => expect(cursor.write).toHaveBeenCalledWith('r', 'next'));
  expect(body(0).get_updates_buf).toBe('previous');
  expect(accepted).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      messageId: good.message_id,
      senderId: 'owner',
      chat: { robotId: 'r', chatId: 'owner' },
      text: 'hello',
      replyTarget: {
        type: 'direct',
        id: 'owner',
        contextToken: good.context_token,
        receivedAt: good.create_time_ms,
      },
    }),
  );
});

it('tolerates a five-second clock skew without extending the reply window', async () => {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  reply({
    ret: 0,
    msgs: [
      { ...event(), create_time_ms: now + 5000 },
      { ...event(), create_time_ms: now + 5001 },
    ],
    get_updates_buf: 'next',
  });
  const accepted = vi.fn();
  await connection().connect(accepted);
  await vi.waitFor(() => expect(cursor.write).toHaveBeenCalledOnce());
  expect(accepted).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      replyTarget: expect.objectContaining({ receivedAt: now }),
    }),
  );
});

it('replays a rejected batch with its old cursor and stops polling after authorization expires', async () => {
  const data = { ret: 0, msgs: [event()], get_updates_buf: 'next' };
  reply(data);
  reply(data);
  reply({ ret: 0, errcode: -14, get_updates_buf: 'invalid' });
  const failed = vi.fn();
  const adapter = connection(failed);
  const accepted = vi.fn().mockRejectedValueOnce(new Error('storage')).mockResolvedValue(undefined);
  await adapter.connect(accepted);
  await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce(), { timeout: 4000 });
  expect(accepted).toHaveBeenCalledTimes(2);
  expect(body(1).get_updates_buf).toBe('previous');
  expect(cursor.write).toHaveBeenCalledExactlyOnceWith('r', 'next');
  expect(adapter.connected).toBe(false);
  expect(failed).toHaveBeenCalledOnce();
  expect(http).toHaveBeenCalledTimes(3);
});

it('rejects stale targets and records one submitted segment only for an explicit success', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  reply({ ret: 0, msgs: [] });
  const a = connection();
  await a.connect(vi.fn());
  await vi.waitFor(() => expect(a.connected).toBe(true));
  const target = {
    type: 'direct' as const,
    id: 'owner',
    contextToken: 'context',
    receivedAt: Date.now(),
  };
  const sent = vi.fn(),
    current = vi.fn(() => true);
  expect(await a.sendText(target, 'text', () => false, sent)).toBe(false);
  for (const wrong of [{ id: 'outsider' }, { type: 'group' as const }, { contextToken: '' }])
    expect(await a.sendText({ ...target, ...wrong }, 'text', current, sent)).toBe(false);
  expect(await a.sendText(target, '中'.repeat(1001), current, sent)).toBe(false);
  expect(http).toHaveBeenCalledOnce();
  for (const data of [{}, { ret: '0' }, { ret: -2 }, { ret: 0, errcode: -2 }]) {
    reply(data);
    await expect(a.sendText(target, 'text', current, sent)).rejects.toThrow();
  }
  http.mockRejectedValueOnce(new Error('private-context'));
  await expect(a.sendText(target, 'text', current, sent)).rejects.not.toThrow('private-context');
  expect(sent).not.toHaveBeenCalled();
  current.mockClear();
  reply({ ret: 0 });
  expect(await a.sendText(target, 'text', current, sent)).toBe(true);
  expect(current).toHaveBeenCalledOnce();
  expect(sent).toHaveBeenCalledExactlyOnceWith(0, 'text', Date.now());
  expect(http).toHaveBeenCalledTimes(7);
  expect(headers(6).get('Authorization')).toBe('Bearer private-token');
  expect(body(6).msg).toMatchObject({
    from_user_id: '',
    to_user_id: 'owner',
    context_token: 'context',
    message_type: 2,
    message_state: 2,
    item_list: [{ type: 1, text_item: { text: 'text' } }],
  });
});

it('accepts a lossless positive uint64 receipt without ret and rejects missing, invalid or conflicting evidence', async () => {
  reply({ ret: 0, msgs: [] });
  const a = connection();
  await a.connect(vi.fn());
  await vi.waitFor(() => expect(a.connected).toBe(true));
  const target = { type: 'direct' as const, id: 'owner', contextToken: 'context' };
  const sent = vi.fn();
  const send = () => a.sendText(target, 'text', () => true, sent);
  for (const raw of [
    '{"message_id":1}',
    '{"message_id":"25","errcode":0}',
    '{"message_id":18446744073709551615}',
  ]) {
    http.mockResolvedValueOnce(new Response(raw));
    expect(await send()).toBe(true);
  }
  for (const raw of [
    '',
    '{}',
    'null',
    '{"message_id":" "}',
    '{"message_id":0}',
    '{"message_id":-1}',
    '{"message_id":1.5}',
    '{"message_id":18446744073709551616}',
    '{"message_id":15,"errcode":-2}',
    '{"message_id":15,"ret":"0"}',
    '{"message_id":15,"ret":-2}',
    '{"message_id":15,"errmsg":"denied"}',
    '{"message_id":15,"ret":0,"error":"failed"}',
  ]) {
    http.mockResolvedValueOnce(new Response(raw));
    await expect(send()).rejects.toThrow();
  }
  expect(sent).toHaveBeenCalledTimes(3);
});
