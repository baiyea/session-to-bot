import { setTimeout as sleep } from 'node:timers/promises';
import type {
  DeviceTicket,
  ProvisioningProvider,
  ReportProvisioningPoll,
} from '../../core/ports.js';
import { RegistrationExpired } from '../../lib/identity.js';
import { appId, request, nonempty, origin, NetworkError, validate } from './http.js';

export function provisioner(): ProvisioningProvider {
  const prompts = new WeakMap<DeviceTicket, (pin: string) => void>();

  function ask(ticket: DeviceTicket, signal: AbortSignal, report?: ReportProvisioningPoll) {
    signal.throwIfAborted();
    return new Promise<string>((resolve, reject) => {
      const cancel = () => {
        prompts.delete(ticket);
        reject(new Error('扫码已结束'));
      };
      signal.addEventListener('abort', cancel, { once: true });
      prompts.set(ticket, pin => {
        signal.removeEventListener('abort', cancel);
        prompts.delete(ticket);
        resolve(pin);
      });
      report?.({ state: 'pin_required' });
    });
  }
  return {
    async begin(signal) {
      const result = await request(signal, 15000, sdk => sdk.fetchQRCode(origin, '3'));
      signal.throwIfAborted();
      const { qrcode: deviceCode, qrcode_img_content: verificationUrl } = result;
      if (
        !nonempty(deviceCode) ||
        !nonempty(verificationUrl) ||
        !/^https:\/\/(?:(?:liteapp|ilinkai)\.)?weixin\.qq\.com\//.test(verificationUrl)
      )
        throw new Error('微信扫码地址无效');
      return { deviceCode, verificationUrl, expiresAt: Date.now() + 480000, intervalMs: 1000 };
    },
    submitPin(ticket, pin) {
      const submit = prompts.get(ticket);
      if (!submit || Date.now() >= ticket.expiresAt || !/^[0-9]{1,12}$/.test(pin))
        throw new Error('请核对微信验证码和扫码状态');
      submit(pin);
    },
    async waitForRobot(ticket, stop, report) {
      const remaining = ticket.expiresAt - Date.now();
      if (remaining <= 0) throw new RegistrationExpired();
      const signal = AbortSignal.any([stop, AbortSignal.timeout(remaining)]);
      let pin: string | undefined;
      try {
        while (Date.now() < ticket.expiresAt) {
          signal.throwIfAborted();
          const verifyCode = pin;
          pin = undefined;
          const result = await request(signal, 35000, sdk =>
            sdk.pollQRStatus(origin, ticket.deviceCode, verifyCode),
          ).catch(error => {
            if (!(error instanceof NetworkError)) throw error;
            return undefined;
          });
          signal.throwIfAborted();
          if (Date.now() >= ticket.expiresAt) break;
          if (!result) report?.({ state: 'network' });
          else if (result.status === 'confirmed') {
            const secret = validate({
              appId,
              botId: result.ilink_bot_id,
              userId: result.ilink_user_id,
              token: result.bot_token,
              baseUrl: result.baseurl,
            });
            report?.({ state: 'success' });
            return secret;
          } else if (
            typeof result.status === 'string' &&
            result.status.includes('need_verifycode')
          ) {
            pin = await ask(ticket, signal, report);
            report?.({ state: 'waiting' });
            continue;
          } else if (result.status === 'expired') {
            break;
          } else if (
            result.status === 'wait' ||
            result.status === 'scaned' ||
            (result.status === 'scaned_but_redirect' &&
              result.redirect_host === new URL(origin).hostname)
          ) {
            report?.({ state: 'waiting' });
          } else {
            report?.({ state: 'rejected' });
            throw new Error('微信扫码未通过，请重新发起');
          }
          await sleep(ticket.intervalMs, undefined, { signal });
        }
      } catch (error) {
        if (stop.aborted || !signal.aborted) throw error;
      }
      report?.({ state: 'expired' });
      throw new RegistrationExpired();
    },
  };
}
