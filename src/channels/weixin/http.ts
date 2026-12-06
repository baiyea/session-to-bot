import type { Payload } from '../../core/ports.js';
import { version } from '../../version.js';

export const origin = 'https://ilinkai.weixin.qq.com';
export const appId = 'bot';
type Tencent = ReturnType<typeof import('./tencent.mjs').createTencent>;

export function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !/[\s\x00-\x1F\x7f]/.test(value);
}

export function validate({ appId: issuedFor, userId, botId, token, baseUrl }: Payload) {
  if (
    issuedFor !== appId ||
    !nonempty(userId) ||
    !nonempty(botId) ||
    userId === botId ||
    !nonempty(token) ||
    (baseUrl !== origin && baseUrl !== origin + '/')
  ) {
    throw new Error('微信授权信息无效，请重新扫码');
  }
  return { appId, userId, botId, token, baseUrl: origin };
}

export class AuthExpired extends Error {}
export class NetworkError extends Error {}
export class NotSent extends Error {}

export async function request(
  signal: AbortSignal,
  timeout: number,
  call: (sdk: Tencent) => Promise<Payload>,
  preflight?: () => boolean,
): Promise<Payload> {
  const { createTencent } = await import('./tencent.mjs');
  // Tencent's QR poll swallows transport errors. Preserve a safe local diagnosis.
  let failure: Error | undefined;
  const sdk = createTencent(async (url, init) => {
    const u = new URL(url);
    if (
      u.origin !== origin ||
      u.username ||
      u.password ||
      new Headers(init.headers).get('iLink-App-Id') !== appId
    )
      throw (failure = new Error('微信请求地址或应用身份无效'));
    const stop = AbortSignal.any([
      signal,
      AbortSignal.timeout(timeout),
      ...(init.signal ? [init.signal] : []),
    ]);
    if (preflight && !preflight()) throw (failure = new NotSent());
    try {
      stop.throwIfAborted();
      const response = await fetch(url, { ...init, redirect: 'error', signal: stop });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401 || response.status === 403)
          throw new AuthExpired('微信授权失效，请重新扫码');
        throw new Error();
      }
      return response;
    } catch (error) {
      throw (failure =
        error instanceof AuthExpired ? error : new NetworkError('微信网络请求未完成'));
    }
  }, 'SessionToBot/' + version);
  let data: Payload;
  try {
    data = await call(sdk);
  } catch (error) {
    if (failure) throw failure;
    // sendMessage throws on non-zero ret. Never forward the attached platform error text.
    if (error instanceof Error && error.message.startsWith('sendMessage ret=-14 '))
      throw new AuthExpired('微信授权失效，请重新扫码');
    throw new Error('微信未确认请求成功');
  }
  if (failure) throw failure;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('微信响应无效');
  if (data.ret === -14 || data.errcode === -14) throw new AuthExpired('微信授权失效，请重新扫码');
  if (
    (data.ret !== undefined && data.ret !== 0) ||
    (data.errcode !== undefined && data.errcode !== 0)
  )
    throw new Error('微信未确认请求成功');
  return data;
}
