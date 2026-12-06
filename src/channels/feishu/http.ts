import type { MessageSent, ReplyTarget } from '../../core/models.js';
import type { WSClient } from './sdk.js';
import { messageId, openId } from './event.js';

type Discovery = NonNullable<ConstructorParameters<typeof WSClient>[0]['httpInstance']>;
type Result = {
  code?: number;
  tenant_access_token?: string;
  expire?: number;
  data?: { message_id?: string; URL?: string };
  bot?: { open_id?: string; app_name?: string };
};
const origin = 'https://open.feishu.cn';
const endpoint = origin + '/callback/ws/endpoint';

async function request(
  url: string,
  body?: unknown,
  headers?: Record<string, string>,
  signal?: AbortSignal,
): Promise<Result> {
  const timeout = AbortSignal.timeout(10_000);
  try {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    if (response.ok) {
      const result = (await response.json()) as Result;
      if (result?.code === 0) return result;
      // Let WSClient distinguish terminal failures from retryable discovery errors.
      if (url === endpoint && typeof result?.code === 'number')
        return { code: result.code, data: {} };
    }
  } catch {
    // Never expose provider responses, request bodies or network diagnostics.
  }
  throw new Error('飞书 API 请求失败');
}

function* fragments(text: string) {
  let part = '',
    bytes = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 3000) {
      yield part;
      part = '';
      bytes = 0;
    }
    part += char;
    bytes += size;
  }
  if (part) yield part;
}

export function feishuHttp(config: { appKey: string; appSecret: string }) {
  let token: { headers: { Authorization: string }; expiresAt: number } | undefined;
  async function authorize(signal?: AbortSignal) {
    if (token && token.expiresAt > Date.now()) return token.headers;
    const result = await request(
      origin + '/open-apis/auth/v3/tenant_access_token/internal',
      {
        app_id: config.appKey,
        app_secret: config.appSecret,
      },
      undefined,
      signal,
    );
    const value = result.tenant_access_token;
    if (typeof value !== 'string' || !value.trim()) throw new Error('飞书访问令牌不可用');
    const headers = { Authorization: 'Bearer ' + value };
    token = { headers, expiresAt: Date.now() + ((result.expire ?? 0) - 60) * 1000 };
    return headers;
  }
  return {
    discovery(signal: AbortSignal) {
      // WSClient only calls request. Restrict discovery to the fixed Feishu endpoint.
      return {
        async request({ url, method, data, headers }) {
          if (url !== endpoint || method?.toLowerCase() !== 'post')
            throw new Error('飞书长连接地址无效');
          const result = await request(endpoint, data, headers, signal);
          if (result.code === 0) {
            const endpointUrl = URL.parse(result.data?.URL ?? '');
            if (
              endpointUrl?.protocol !== 'wss:' ||
              !endpointUrl.hostname.endsWith('.feishu.cn') ||
              endpointUrl.username ||
              endpointUrl.password ||
              endpointUrl.port
            )
              throw new Error('飞书长连接地址无效');
          }
          return result;
        },
      } as Discovery;
    },
    async info(signal: AbortSignal) {
      const { bot } = await request(
        origin + '/open-apis/bot/v3/info',
        undefined,
        await authorize(signal),
        signal,
      );
      return {
        id: openId(bot?.open_id) ? bot.open_id : undefined,
        name: typeof bot?.app_name === 'string' ? bot.app_name.trim() || undefined : undefined,
      };
    },
    async sendText(
      target: ReplyTarget,
      text: string,
      isCurrent = () => true,
      onSent?: MessageSent,
    ) {
      if (!messageId(target.id)) throw new Error('飞书原消息 ID 无效');
      const url = origin + '/open-apis/im/v1/messages/' + target.id + '/reply';
      let part = 0;
      for (const chunk of fragments(text)) {
        if (!isCurrent()) return false;
        const headers = await authorize();
        if (!isCurrent()) return false;
        const result = await request(
          url,
          {
            msg_type: 'text',
            content: JSON.stringify({ text: chunk }),
            reply_in_thread: target.inThread === true,
          },
          headers,
        );
        if (!messageId(result.data?.message_id)) throw new Error('飞书未确认消息提交');
        onSent?.(part++, chunk, Date.now());
      }
      return true;
    },
  };
}
