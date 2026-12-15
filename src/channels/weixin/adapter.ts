import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ChannelPort, Payload } from '../../core/ports.js';
import type { InboundMessage } from '../../core/models.js';
import { ROBOT_MESSAGE_RETENTION_MS } from '../../lib/identity.js';
import { AuthExpired, NotSent, nonempty, request, validate } from './http.js';
import { provisioner } from './provisioning.js';

type Cursors = {
  read(robotId: string): string;
  write(robotId: string, cursor: string): void | Promise<void>;
};
type Secret = ReturnType<typeof validate>;

function validMessageId(id: unknown): id is string {
  return typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 0xffffffffffffffffn;
}

function submitted({ ret, message_id, errmsg, error }: Payload) {
  // request rejects any conflicting ret/errcode before this check.
  if (error || (errmsg && (typeof errmsg !== 'string' || !/^(ok)?$/i.test(errmsg.trim()))))
    return false;
  return ret === 0 || (ret === undefined && validMessageId(message_id));
}

function inbound(
  robotId: string,
  { userId, botId }: Secret,
  event: Payload | null,
): InboundMessage | undefined {
  if (
    !event ||
    event.message_type !== 1 ||
    event.from_user_id !== userId ||
    event.to_user_id !== botId ||
    Object.keys(event).some(key => /group|room/i.test(key) && event[key] !== '') ||
    (event.message_state !== undefined && event.message_state !== 0 && event.message_state !== 2) ||
    event.delete_time_ms
  )
    return;
  const {
    message_id: messageId,
    context_token: contextToken,
    create_time_ms: receivedAt,
    item_list,
  } = event;
  const now = Date.now();
  if (
    !validMessageId(messageId) ||
    !nonempty(contextToken) ||
    typeof receivedAt !== 'number' ||
    !Number.isSafeInteger(receivedAt) ||
    receivedAt > now + 5000 ||
    now - receivedAt >= ROBOT_MESSAGE_RETENTION_MS ||
    !Array.isArray(item_list) ||
    item_list.length !== 1 ||
    item_list[0]?.type !== 1
  )
    return;
  const text: unknown = item_list[0].text_item?.text;
  if (typeof text !== 'string' || !text.trim()) return;
  return {
    chat: { robotId, chatId: userId },
    chatName: '微信单聊',
    senderId: userId,
    senderName: '本人',
    messageId,
    text,
    replyTarget: {
      type: 'direct',
      id: userId,
      contextToken,
      receivedAt: Math.min(now, receivedAt),
    },
  };
}

export function weixinPort(cursors: Cursors): ChannelPort {
  function publicId({ appId: issuedFor, userId, botId }: Payload) {
    return createHash('sha256')
      .update(JSON.stringify([issuedFor, botId, userId]))
      .digest('hex');
  }
  return {
    id: 'weixin',
    name: '微信',
    pendingName: '微信 ClawBot',
    qrOnly: true,
    needsName: () => false,
    account: fields => publicId(validate(fields)),
    publicId,
    validate,
    provisioner: provisioner(),
    publicError: () => '微信连接失败，请检查网络或重新扫码授权',
    connection(robotId, fields, onConnected, onFailed) {
      const secret = validate(fields);
      let stop: AbortController | undefined;
      let running: Promise<void> | undefined;
      let connected = false;

      function fail(controller: AbortController) {
        if (controller.signal.aborted) return;
        controller.abort();
        connected = false;
        onFailed?.();
      }

      async function poll(
        controller: AbortController,
        accept: (message: InboundMessage) => Promise<void>,
      ) {
        const { signal } = controller;
        let retryMs = 1000;
        let timeoutMs = 40000;
        while (!signal.aborted) {
          let pauseMs = 250;
          try {
            const cursor = cursors.read(robotId);
            const result = await request(signal, timeoutMs, sdk =>
              sdk.getUpdates({
                token: secret.token,
                baseUrl: secret.baseUrl,
                timeoutMs,
                get_updates_buf: cursor,
              }),
            );
            if (signal.aborted) return;
            if (!Array.isArray(result.msgs) && !(result.ret === 0 && result.msgs === undefined))
              throw new Error('微信消息格式无效');
            if (!connected) {
              connected = true;
              onConnected?.();
            }
            if (Array.isArray(result.msgs)) {
              for (const event of result.msgs) {
                if (signal.aborted) return;
                const message = inbound(robotId, secret, event);
                if (message) await accept(message);
              }
            }
            if (signal.aborted) return;
            const next = result.get_updates_buf;
            if (nonempty(next) && next !== cursor) await cursors.write(robotId, next);
            const timeout = result.longpolling_timeout_ms;
            if (typeof timeout === 'number' && Number.isSafeInteger(timeout) && timeout > 0)
              timeoutMs = Math.min(timeout, 60000) + 5000;
            retryMs = 1000;
          } catch (error) {
            if (signal.aborted) return;
            connected = false;
            if (error instanceof AuthExpired) return fail(controller);
            pauseMs = retryMs;
            retryMs = Math.min(retryMs * 2, 30000);
          }
          await sleep(pauseMs, undefined, { signal }).catch(() => {});
        }
      }

      return {
        get connected() {
          return connected;
        },
        async connect(onMessage) {
          if (stop && !stop.signal.aborted) return;
          stop = new AbortController();
          running = poll(stop, onMessage);
        },
        async disconnect() {
          connected = false;
          stop?.abort();
          await running;
        },
        async sendText(target, text, isCurrent, onSent) {
          const controller = stop;
          if (
            !connected ||
            !controller ||
            target.type !== 'direct' ||
            target.id !== secret.userId ||
            !nonempty(target.contextToken) ||
            !text ||
            Buffer.byteLength(text) > 3000
          )
            return false;
          const msg = {
            from_user_id: '',
            to_user_id: secret.userId,
            client_id: randomUUID(),
            message_type: 2,
            message_state: 2,
            context_token: target.contextToken,
            item_list: [{ type: 1, text_item: { text } }],
          };
          if (!isCurrent) return false;
          try {
            const receipt = await request(
              controller.signal,
              15000,
              sdk =>
                sdk.sendMessage({
                  token: secret.token,
                  baseUrl: secret.baseUrl,
                  timeoutMs: 15000,
                  body: { msg },
                }),
              () => isCurrent() && connected && controller === stop && !controller.signal.aborted,
            );
            if (!submitted(receipt)) throw new Error('微信提交结果未知');
          } catch (error) {
            if (error instanceof NotSent) return false;
            if (error instanceof AuthExpired) fail(controller);
            throw error;
          }
          onSent?.(0, text, Date.now());
          return true;
        },
      };
    },
  };
}
