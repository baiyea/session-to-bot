import { afterEach, expect, it, vi } from 'vitest';
import { feishuHttp } from './http.js';

const config = { appKey: 'cli_0123456789abcdef', appSecret: 'secret' };
const signal = new AbortController().signal;
const target = { type: 'group', id: 'om_original', inThread: true } as const;
const base = 'https://open.feishu.cn/open-apis/';
const token = { code: 0, tenant_access_token: 'tenant', expire: 7200 };
const receipt = { code: 0, data: { message_id: 'om_reply' } };
function stub(...results: unknown[]) {
  const fetch = vi.fn();
  for (const result of results) fetch.mockResolvedValueOnce(Response.json(result));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
afterEach(() => vi.unstubAllGlobals());

it('uses only fixed HTTPS endpoints and caches the tenant token within the connection', async () => {
  const api = feishuHttp(config);
  const fetch = stub(token, { code: 0, bot: { open_id: 'ou_bot', app_name: '助手' } }, receipt);
  expect(await api.info(signal)).toEqual({ name: '助手', id: 'ou_bot' });
  expect(await api.sendText(target, '回复')).toBe(true);
  const calls = fetch.mock.calls;
  expect(calls.map(([url]) => url)).toEqual([
    base + 'auth/v3/tenant_access_token/internal',
    base + 'bot/v3/info',
    base + 'im/v1/messages/om_original/reply',
  ]);
  expect(JSON.parse(calls[0][1].body)).toEqual({ app_id: config.appKey, app_secret: 'secret' });
  expect(calls[1][1]).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer tenant' } });
  expect(JSON.parse(calls[2][1].body)).toEqual({
    msg_type: 'text',
    content: '{"text":"回复"}',
    reply_in_thread: true,
  });
  for (const [, options] of calls)
    expect(options).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) });
});

it('rejects missing original message ids and path traversal before sending', async () => {
  const fetch = stub();
  await expect(
    feishuHttp(config).sendText({ ...target, id: 'om_/../other' }, 'x'),
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  { code: 0 },
  { code: 42, msg: 'secret', data: receipt.data },
  { code: 0, data: { message_id: '' } },
])('does not replay or record unconfirmed fragments %#', async bad => {
  const fetch = stub(token, receipt, bad);
  const sent = vi.fn();
  const first = '中'.repeat(999);
  await expect(
    feishuHttp(config).sendText(target, first + '😀'.repeat(1000), () => true, sent),
  ).rejects.toThrow(/^飞书/);
  expect(sent).toHaveBeenCalledTimes(1);
  expect(sent).toHaveBeenCalledWith(0, first, expect.any(Number));
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(JSON.parse(JSON.parse(fetch.mock.calls[2][1].body).content).text).toBe('😀'.repeat(750));
});

it('checks the binding after token acquisition and between fragments', async () => {
  let current = true;
  const fetch = stub(token, receipt);
  const api = feishuHttp(config);
  const pending = api.sendText(target, 'x', () => current);
  current = false;
  expect(await pending).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
  current = true;
  expect(
    await api.sendText(
      target,
      'x'.repeat(6000),
      () => current,
      () => {
        current = false;
      },
    ),
  ).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('sanitizes provider and network errors', async () => {
  const api = feishuHttp(config);
  stub({ code: 1, msg: 'secret' }).mockRejectedValueOnce(new Error('secret'));
  for (let i = 0; i < 2; i++) await expect(api.info(signal)).rejects.toThrow(/^飞书 API 请求失败$/);
});

it('limits SDK discovery to the official endpoint and prohibits redirects', async () => {
  const fetch = stub({ code: 0, data: { URL: 'wss://msg-frontier.feishu.cn/ws/v2' } });
  const http = feishuHttp(config).discovery(signal);
  const url = 'https://open.feishu.cn/callback/ws/endpoint';
  await expect(http.request({ url: 'https://other.cn' })).rejects.toThrow();
  await http.request({ url, data: { AppID: config.appKey, AppSecret: 'secret' }, method: 'post' });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]).toMatchObject([url, { redirect: 'error', method: 'POST' }]);
});

it.each([
  'ws://open.feishu.cn',
  'wss://open.feishu.cn.evil.test',
  'wss://open.feishu.cn@evil.test',
])('refuses a foreign or insecure socket URL %#', async URL => {
  stub({ code: 0, data: { URL } });
  const request = feishuHttp(config).discovery(signal).request({
    url: 'https://open.feishu.cn/callback/ws/endpoint',
    method: 'post',
    data: {},
  });
  await expect(request).rejects.toThrow(/^飞书长连接地址无效$/);
});
