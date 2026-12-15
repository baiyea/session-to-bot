import type { ChannelAdapter } from '../protocol.js';
import type { InboundMessage, ReplyTarget } from '../../core/models.js';
import { parseRobotText } from './event.js';
import { createRobotStream, type StreamClient } from './stream.js';

export type { StreamClient } from './stream.js';
export type DingTalkConfig = { robotId: string; appKey: string; appSecret: string };

export function createDingTalkChannel(
  config: DingTalkConfig,
  {
    makeClient = createRobotStream,
    fetcher = fetch,
    onConnected,
  }: {
    makeClient?: (config: DingTalkConfig) => StreamClient;
    fetcher?: typeof fetch;
    onConnected?: () => void;
  } = {},
): ChannelAdapter & { readonly connected: boolean } {
  let client: StreamClient | undefined;
  let stop: AbortController | undefined;
  let reconnect: NodeJS.Timeout | undefined;
  let connecting: Promise<void> | undefined;
  let token: { value: string; expiresAt: number } | undefined;

  async function open(onMessage: (message: InboundMessage) => Promise<void>, signal: AbortSignal) {
    const stream = makeClient(config);
    client = stream;
    stream.onMessage(event => {
      if (signal.aborted || client !== stream) return;
      const message = parseRobotText(config.robotId, event.data);
      void Promise.resolve()
        .then(async () => {
          if (signal.aborted || client !== stream) return;
          if (message) await onMessage(message);
          if (!signal.aborted && client === stream) stream.acknowledge(event.headers.messageId);
        })
        .catch(() => {
          console.error('钉钉事件暂未确认，等待平台重投');
        });
    });
    try {
      await stream.connect(AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
      if (signal.aborted || !stream.connected) throw new Error();
      onConnected?.();
    } catch {
      stream.disconnect();
      if (client === stream) client = undefined;
      throw new Error('钉钉连接失败，请检查应用凭证、Stream 设置与网络');
    }
  }

  async function post(path: string, data: object, authorization?: string) {
    try {
      const response = await fetcher('https://api.dingtalk.com' + path, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: {
          'content-type': 'application/json',
          ...(authorization ? { 'x-acs-dingtalk-access-token': authorization } : {}),
        },
        body: JSON.stringify(data),
      });
      if (response.ok) return (await response.json()) as Record<string, unknown>;
    } catch {
      // The provider response can contain credentials or user content.
    }
    throw new Error('钉钉 API 请求失败');
  }

  async function accessToken() {
    if (token && token.expiresAt > Date.now()) return token.value;
    const result = await post('/v1.0/oauth2/accessToken', {
      appKey: config.appKey,
      appSecret: config.appSecret,
    });
    if (typeof result.accessToken !== 'string' || !result.accessToken)
      throw new Error('钉钉访问令牌不可用');
    token = {
      value: result.accessToken,
      expiresAt: Date.now() + (Number(result.expireIn) - 60) * 1000,
    };
    return token.value;
  }

  async function sendChunk(target: ReplyTarget, content: string, isCurrent: () => boolean) {
    if (!isCurrent()) return false;
    const authorization = await accessToken();
    if (!isCurrent()) return false;
    const group = target.type === 'group';
    const result = await post(
      group ? '/v1.0/robot/groupMessages/send' : '/v1.0/robot/oToMessages/batchSend',
      {
        robotCode: target.robotCode ?? config.appKey,
        ...(group ? { openConversationId: target.id } : { userIds: [target.id] }),
        msgKey: 'sampleText',
        msgParam: JSON.stringify({ content }),
      },
      authorization,
    );
    if (
      !result.processQueryKey ||
      result.success === false ||
      (Array.isArray(result.invalidStaffIdList) && result.invalidStaffIdList.length) ||
      (Array.isArray(result.flowControlledStaffIdList) && result.flowControlledStaffIdList.length)
    ) {
      throw new Error('钉钉未确认消息提交');
    }
    return true;
  }

  return {
    get connected() {
      return Boolean(client?.connected && !stop?.signal.aborted);
    },
    async connect(onMessage) {
      if (stop) return;
      const controller = new AbortController();
      stop = controller;
      const { signal } = controller;
      try {
        await open(onMessage, signal);
      } catch (error) {
        if (stop === controller) stop = undefined;
        throw error;
      }
      if (signal.aborted) return;
      reconnect = setInterval(() => {
        if (signal.aborted || client?.connected || connecting) return;
        client?.disconnect();
        connecting = open(onMessage, signal)
          .catch(() => {})
          .finally(() => {
            connecting = undefined;
          });
      }, 5_000);
      reconnect.unref();
    },
    async disconnect() {
      stop?.abort();
      stop = undefined;
      clearInterval(reconnect);
      const stream = client;
      client = undefined;
      stream?.disconnect();
    },
    async sendText(target, text, isCurrent = () => true, onSent) {
      let chunk = '';
      let bytes = 0;
      let part = 0;
      async function send() {
        if (!(await sendChunk(target, chunk, isCurrent))) return false;
        onSent?.(part++, chunk, Date.now());
        return true;
      }
      for (const character of text) {
        const length = Buffer.byteLength(character);
        if (bytes + length > 3000) {
          if (!(await send())) return false;
          chunk = '';
          bytes = 0;
        }
        chunk += character;
        bytes += length;
      }
      return chunk ? send() : true;
    },
  };
}
