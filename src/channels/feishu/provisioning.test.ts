import { expect, it } from 'vitest';
import { createFeishuProvisioner } from './provisioning.js';

const result = { client_id: 'cli_0123456789abcdef', client_secret: 'secret' };
const qr = { url: 'https://open.feishu.cn/page/launch?code=test', expireIn: 60 };

it('requests only bot messaging and keeps the receipt out of the invitation', async () => {
  const provider = createFeishuProvisioner(async options => {
    expect(options.createOnly).toBe(true);
    expect(options.addons).toEqual({
      preset: false,
      scopes: {
        tenant: [
          'im:message.p2p_msg:readonly',
          'im:message.group_at_msg:readonly',
          'im:message:send_as_bot',
        ],
      },
      events: { items: { tenant: ['im.message.receive_v1'] } },
    });
    options.onQRCodeReady(qr);
    return result;
  });
  const { signal } = new AbortController();
  const ticket = await provider.begin(signal);
  expect(ticket.verificationUrl).toBe(qr.url);
  expect(JSON.stringify(ticket)).not.toContain('secret');
  expect(await provider.waitForRobot(ticket, signal)).toEqual({
    appKey: result.client_id,
    appSecret: 'secret',
  });
  await expect(provider.waitForRobot(ticket, signal)).rejects.toThrow();
});

it.each([
  'http://open.feishu.cn/',
  'https://open.feishu.cn.evil.test/',
  'https://a@open.feishu.cn/',
])('rejects %s', async url => {
  const provider = createFeishuProvisioner(async options => {
    options.onQRCodeReady({ ...qr, url });
    return result;
  });
  await expect(provider.begin(new AbortController().signal)).rejects.toThrow();
});

it('ignores a late receipt after cancellation', async () => {
  const controller = new AbortController();
  const provider = createFeishuProvisioner(async options => {
    options.onQRCodeReady(qr);
    await Promise.resolve();
    return result;
  });
  const ticket = await provider.begin(controller.signal);
  controller.abort();
  await expect(provider.waitForRobot(ticket, controller.signal)).rejects.toThrow();
});
