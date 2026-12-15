import { setTimeout as delay } from 'node:timers/promises';
import { RegistrationExpired } from '../protocol.js';
import type { ProvisioningProvider, ReportProvisioningPoll } from '../protocol.js';

const endpoint = 'https://oapi.dingtalk.com/app/registration/';
class RetryableRegistrationError extends Error {}

export function createDingTalkProvisioner(fetcher = fetch): ProvisioningProvider {
  async function post(
    action: 'init' | 'begin' | 'poll',
    input: object,
    signal: AbortSignal,
    report?: ReportProvisioningPoll,
  ) {
    let response: Response;
    try {
      response = await fetcher(endpoint + action, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
    } catch {
      signal.throwIfAborted();
      report?.({ state: 'network' });
      throw new RetryableRegistrationError();
    }
    if (!response.ok) {
      report?.({ state: 'http_error', code: response.status });
      if (response.status === 429 || response.status >= 500) throw new RetryableRegistrationError();
      throw new Error('钉钉注册服务请求失败');
    }
    const data = (await response.json().catch(() => {
      report?.({ state: 'invalid_response' });
      throw new RetryableRegistrationError();
    })) as Record<string, unknown> | null;
    if (data?.errcode !== 0) {
      const code = data?.errcode;
      report?.(
        typeof code === 'number' && Number.isSafeInteger(code)
          ? { state: 'platform_error', code }
          : { state: 'invalid_response' },
      );
      throw new Error('钉钉注册服务拒绝请求');
    }
    return data;
  }

  return {
    async begin(signal) {
      // The official DingTalk connector uses this registration template to create a Stream-enabled robot.
      const init = await post('init', { source: 'DING_DWS_CLAW' }, signal);
      if (typeof init.nonce !== 'string' || !init.nonce) throw new Error('钉钉缺少注册凭据');
      const data = await post('begin', { nonce: init.nonce }, signal);
      if (
        typeof data.device_code !== 'string' ||
        !data.device_code ||
        typeof data.verification_uri_complete !== 'string' ||
        typeof data.expires_in !== 'number' ||
        !Number.isFinite(data.expires_in) ||
        data.expires_in <= 0 ||
        typeof data.interval !== 'number' ||
        !Number.isFinite(data.interval) ||
        data.interval <= 0
      ) {
        throw new Error('钉钉扫码回执无效');
      }
      const verification = new URL(data.verification_uri_complete);
      if (
        verification.origin !== 'https://open-dev.dingtalk.com' ||
        verification.username ||
        verification.password ||
        verification.pathname !== '/openapp/registration/openClaw'
      )
        throw new Error('钉钉扫码地址不受支持');
      return {
        deviceCode: data.device_code,
        verificationUrl: verification.href,
        expiresAt: Date.now() + Math.min(data.expires_in, 7_200) * 1_000,
        intervalMs: Math.max(1, data.interval) * 1_000,
      };
    },
    async waitForRobot(ticket, signal, report) {
      let interval = ticket.intervalMs;
      let unknownSince: number | undefined;
      while (Date.now() < ticket.expiresAt) {
        await delay(Math.min(interval, ticket.expiresAt - Date.now()), undefined, { signal });
        if (Date.now() >= ticket.expiresAt) break;
        let data: Awaited<ReturnType<typeof post>>;
        try {
          data = await post('poll', { device_code: ticket.deviceCode }, signal, report);
        } catch (error) {
          if (signal.aborted || !(error instanceof RetryableRegistrationError)) throw error;
          interval = Math.min(interval * 2, 30_000);
          continue;
        }
        interval = ticket.intervalMs;
        const status =
          typeof data.status === 'string' ? data.status.trim().toUpperCase() : undefined;
        if (status === 'WAITING') {
          unknownSince = undefined;
          report?.({ state: 'waiting' });
          continue;
        }
        if (status === 'EXPIRED') {
          report?.({ state: 'expired' });
          break;
        }
        if (status === 'SUCCESS') {
          if (
            typeof data.client_id === 'string' &&
            data.client_id &&
            typeof data.client_secret === 'string' &&
            data.client_secret
          ) {
            report?.({ state: 'success' });
            return { appKey: data.client_id, appSecret: data.client_secret };
          }
          report?.({ state: 'invalid_receipt' });
        } else if (status === 'FAIL') {
          report?.({ state: 'rejected' });
        } else {
          report?.({ state: 'unknown' });
          // The DingTalk connector allows a two-minute grace period for unrecognized poll states.
          unknownSince ??= Date.now();
          if (Date.now() - unknownSince < 120_000) continue;
        }
        throw new Error('钉钉未确认创建机器人');
      }
      throw new RegistrationExpired();
    },
  };
}
