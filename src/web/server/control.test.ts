import { it, vi, expect } from 'vitest';
import { createApp } from './main.js';
import { issueBootstrap } from './web-auth.js';
it('enforces origin, single use, CSRF, allow list and generation before IPC', async () => {
  const origin = 'http://127.0.0.1:1234',
    host = '127.0.0.1:1234',
    key = 'fake';
  const ipc = vi.fn(async () => ({ ok: true, data: null }));
  const app = createApp(origin, key, ipc);
  const post = (route, data, extra = {}) =>
    app.request(origin + '/api/' + route, {
      method: 'POST',
      headers: { host, origin, 'content-type': 'application/json', ...extra },
      body: JSON.stringify(data),
    });
  const token = issueBootstrap(key);
  const login = await post('bootstrap', { token });
  expect(login.status).toBe(200);
  expect((await post('bootstrap', { token })).status).toBe(401);
  const headers = {
    cookie: login.headers.get('set-cookie').split(';')[0],
    'x-session-to-bot-csrf': (await login.json()).csrf,
  };
  const unbind = { command: 'channel.unbind', data: { robotId: 'r', bindingId: 'b' } };
  for (const h of [
    { ...headers, host: 'bad' },
    { ...headers, origin: 'https://bad.example' },
    { ...headers, 'x-session-to-bot-csrf': 'x' },
  ])
    expect((await post('control', unbind, h)).ok).toBe(false);
  for (const r of [
    { command: 'daemon.shutdown' },
    { command: 'update.shutdown', data: { token: 'a'.repeat(64) } },
    { command: 'update.health', data: { token: 'a'.repeat(64) } },
    { command: 'web.open' },
    { command: 'unknown' },
    { command: 'channel.unbind', data: { robotId: 'r' } },
    { command: 'channel.robot.validate', data: { platform: 'fake' } },
  ])
    expect((await post('control', r, headers)).ok).toBe(false);
  expect(ipc).not.toHaveBeenCalled();
  expect((await post('control', unbind, headers)).ok).toBe(true);
  expect(ipc).toHaveBeenCalledExactlyOnceWith(unbind);
  const validate = { command: 'channel.robot.validate', data: { platform: 'fake', input: {} } };
  expect((await post('control', validate, headers)).ok).toBe(true);
  expect(ipc).toHaveBeenLastCalledWith(validate);
  expect((await app.request(origin + '/api/ready', { headers: { host } })).ok).toBe(false);
});
import { isOwnedAdmin } from './launcher.js';
it('rejects a counterfeit ready signature', async () => {
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(null, { status: 204, headers: { 'x-session-to-bot-proof': '0'.repeat(64) } }),
  );
  try {
    expect(await isOwnedAdmin('http://127.0.0.1:10000', 'key')).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
