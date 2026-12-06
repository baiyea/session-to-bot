import type { InboundMessage } from '../../core/models.js';
import type { EventDispatcher } from './sdk.js';

type Receive = NonNullable<Parameters<EventDispatcher['register']>[0]['im.message.receive_v1']>;

export function messageId(id: unknown): id is string {
  return typeof id === 'string' && /^om_[\w-]+$/.test(id);
}

export function openId(id: unknown): id is string {
  return typeof id === 'string' && /^ou_[\w-]+$/.test(id);
}

export function parseText(
  config: { robotId: string; appKey: string },
  botId: string | undefined,
  event: Parameters<Receive>[0],
): InboundMessage | undefined {
  const { sender, message } = event;
  const senderId = sender?.sender_id?.open_id;
  if (
    event.app_id !== config.appKey ||
    sender?.sender_type !== 'user' ||
    !openId(senderId) ||
    senderId === botId
  )
    return;
  if (
    message?.message_type !== 'text' ||
    typeof message.content !== 'string' ||
    !messageId(message.message_id)
  )
    return;
  const chatId = message.chat_id;
  if (typeof chatId !== 'string' || !/^oc_[\w-]+$/.test(chatId)) return;
  const group = message.chat_type === 'group';
  if (!group && message.chat_type !== 'p2p') return;
  let text: string;
  try {
    const content = JSON.parse(message.content);
    if (typeof content?.text !== 'string') return;
    text = content.text;
  } catch {
    return;
  }
  if (group) {
    if (!openId(botId) || !Array.isArray(message.mentions)) return;
    const keys = new Set(message.mentions.filter(m => m?.id?.open_id === botId).map(m => m.key));
    const stripped = text.replace(/@_user_\d+/g, key => (keys.has(key) ? '' : key));
    if (stripped === text) return;
    text = stripped;
  }
  text = text.trim();
  if (!text) return;
  return {
    chat: { robotId: config.robotId, chatId },
    chatName: group ? chatId : senderId,
    senderId,
    senderName: senderId,
    messageId: message.message_id,
    text,
    replyTarget: {
      type: group ? 'group' : 'direct',
      id: message.message_id,
      ...(message.thread_id ? { inThread: true } : {}),
    },
  };
}
