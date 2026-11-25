import type { InboundMessage } from '../../core/contracts.js'

export function parseRobotText(robotId: string, payload: string): InboundMessage | undefined {
  let event: unknown
  try { event = JSON.parse(payload) } catch { return }
  if (!event || typeof event !== 'object') return
  const data = event as Record<string, unknown>
  if (data.msgtype !== 'text' || !data.text || typeof data.text !== 'object') return
  const content = (data.text as Record<string, unknown>).content
  if (typeof content !== 'string' || !content.trim()) return
  const group = String(data.conversationType) === '2'
  if (!group && String(data.conversationType) !== '1') return
  const chatId = data.conversationId
  const senderId = data.senderStaffId
  const messageId = data.msgId
  if (typeof chatId !== 'string' || !chatId || typeof senderId !== 'string' || !senderId
    || typeof messageId !== 'string' || !messageId) return
  const senderName = typeof data.senderNick === 'string' && data.senderNick ? data.senderNick : senderId
  const chatName = group && typeof data.conversationTitle === 'string' ? data.conversationTitle : group ? chatId : senderName
  return {
    chat: { robotId, chatId }, chatName, senderId, senderName, messageId, text: content.trim(),
    ...(typeof data.senderCorpId === 'string' && data.senderCorpId ? { senderCorpId: data.senderCorpId } : {}),
    replyTarget: {
      type: group ? 'group' : 'direct',
      id: group ? chatId : senderId,
      ...(typeof data.robotCode === 'string' && data.robotCode ? { robotCode: data.robotCode } : {}),
    },
  }
}
