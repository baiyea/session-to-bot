import type { DeviceTicket, ProvisioningProvider } from '../../core/ports.js';
import { RegistrationExpired } from '../../lib/identity.js';

type Register = typeof import('./sdk.js').registerApp;

export function createFeishuProvisioner(
  register: Register = async options => (await import('./sdk.js')).registerApp(options),
): ProvisioningProvider {
  // The SDK starts polling as soon as it emits the QR. Keep the result private
  // and keyed to the exact ticket, including when it arrives before wait().
  const receipts = new WeakMap<DeviceTicket, ReturnType<Register>>();
  return {
    async begin(signal) {
      signal.throwIfAborted();
      const stop = new AbortController();
      const abort = AbortSignal.any([signal, stop.signal]);
      const timeout = setTimeout(() => stop.abort(), 15_000);
      try {
        return await new Promise<DeviceTicket>((resolve, reject) => {
          abort.addEventListener('abort', () => reject(new Error('飞书扫码已中止')), {
            once: true,
          });
          const receipt = Promise.resolve().then(() =>
            register({
              signal: abort,
              source: 'SessionToBot',
              createOnly: true,
              appPreset: { name: 'SessionToBot' },
              addons: {
                preset: false,
                scopes: {
                  tenant: [
                    'im:message.p2p_msg:readonly',
                    'im:message.group_at_msg:readonly',
                    'im:message:send_as_bot',
                  ],
                },
                events: { items: { tenant: ['im.message.receive_v1'] } },
              },
              onQRCodeReady({ url, expireIn }) {
                abort.throwIfAborted();
                const link = new URL(url);
                if (
                  !['https://open.feishu.cn', 'https://accounts.feishu.cn'].includes(link.origin) ||
                  link.username ||
                  link.password ||
                  !Number.isFinite(expireIn) ||
                  expireIn <= 0 ||
                  expireIn > 3600
                )
                  throw new Error('无效飞书授权地址或有效期');
                const ticket = {
                  verificationUrl: url,
                  expiresAt: Date.now() + expireIn * 1000,
                  deviceCode: '',
                  intervalMs: 0,
                };
                receipts.set(ticket, receipt);
                resolve(ticket);
              },
            }),
          );
          void receipt.catch(() => reject(new Error('飞书扫码失败')));
        });
      } finally {
        clearTimeout(timeout);
      }
    },
    async waitForRobot(ticket, signal) {
      const pending = receipts.get(ticket);
      receipts.delete(ticket);
      const result = await pending;
      signal.throwIfAborted();
      if (Date.now() >= ticket.expiresAt) throw new RegistrationExpired();
      if (
        !result ||
        result.user_info?.tenant_brand === 'lark' ||
        !/^cli_[a-f0-9]{16}$/i.test(result.client_id) ||
        !result.client_secret?.trim()
      )
        throw new Error('无效飞书机器人凭据');
      return { appKey: result.client_id, appSecret: result.client_secret };
    },
  };
}
