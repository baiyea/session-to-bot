import { describe, expect, it, vi } from 'vitest'
import { createBridge } from './bridge.js'
import { openStore } from './store.js'
import type { InboundMessage, TurnResult } from './contracts.js'

const chat = { robotId: 'robot', chatId: 'group' }
const session = { agent: 'codex' as const, sessionId: 'work', cwd: process.cwd() }
const message = (messageId: string, senderId = 'owner'): InboundMessage => ({
  chat, chatName: 'Group', senderId, senderName: senderId, messageId,
  text: messageId, replyTarget: { type: 'group', id: chat.chatId },
})

function fixture(canDeliver?: (robotId: string) => boolean) {
  const store = openStore(':memory:')
  const continueSession = vi.fn(async (): Promise<TurnResult> => ({ kind: 'completed', text: 'reply' }))
  const sendText = vi.fn(async () => {})
  const bridge = createBridge({ store, agent: { listSessions: async () => [], continueSession }, sendText, canDeliver })
  return { store, bridge, continueSession, sendText }
}

describe('message bridge', () => {
  it('ignores_duplicate_events and discovers unbound chats', async () => {
    const { store, bridge, continueSession, sendText } = fixture()
    bridge.start()
    await bridge.accept(message('announce'))
    expect(store.listChats()[0]?.senders).toEqual([{ id: 'owner', name: 'owner' }])
    store.bind(chat, session, ['owner'])
    await Promise.all([bridge.accept(message('one')), bridge.accept(message('one'))])
    await bridge.idle()
    expect(continueSession).toHaveBeenCalledTimes(1)
    expect(sendText).toHaveBeenCalledWith('robot', { type: 'group', id: 'group' }, 'reply', expect.any(Function))
    store.close()
  })

  it('serializes_same_session and rejects_unapproved_sender', async () => {
    const { store, bridge, continueSession, sendText } = fixture()
    store.bind(chat, session, ['owner'])
    let simultaneous = 0
    let maxConcurrentForSession = 0
    continueSession.mockImplementation(async () => {
      simultaneous++
      maxConcurrentForSession = Math.max(maxConcurrentForSession, simultaneous)
      await new Promise<void>(resolve => setImmediate(resolve))
      simultaneous--
      return { kind: 'completed', text: 'reply' }
    })
    bridge.start()
    await Promise.all([bridge.accept(message('1')), bridge.accept(message('2')), bridge.accept(message('3', 'other'))])
    await bridge.idle()
    expect(maxConcurrentForSession).toBe(1)
    expect(continueSession).toHaveBeenCalledTimes(2)
    expect(sendText).toHaveBeenCalledTimes(2)
    store.close()
  })

  it('holds recovered messages until their robot can reply', async () => {
    let connected = false
    const { store, bridge, continueSession, sendText } = fixture(() => connected)
    store.bind(chat, session, ['owner'])
    await bridge.accept(message('offline'))
    bridge.start()
    await bridge.idle()
    expect(continueSession).not.toHaveBeenCalled()
    expect(store.deliveryStatus(chat.robotId, 'offline')).toBe('pending')
    connected = true
    bridge.wake()
    await bridge.idle()
    expect(sendText).toHaveBeenCalledOnce()
    store.close()
  })

  it('does not begin sending a completed answer after stop', async () => {
    const { store, bridge, continueSession, sendText } = fixture()
    store.bind(chat, session, ['owner'])
    let finish: (value: TurnResult) => void = () => {}
    continueSession.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    bridge.start()
    await bridge.accept(message('one'))
    await vi.waitFor(() => expect(continueSession).toHaveBeenCalledOnce())
    const stopping = bridge.stop()
    finish({ kind: 'completed', text: 'late reply' })
    await stopping
    expect(sendText).not.toHaveBeenCalled()
    expect(store.deliveryStatus(chat.robotId, 'one')).toBe('interrupted')
    store.close()
  })

  it('drops_reply_after_rebind', async () => {
    const { store, bridge, continueSession, sendText } = fixture()
    store.bind(chat, session, ['owner'])
    continueSession.mockImplementation(async () => {
      store.bind(chat, { ...session, sessionId: 'new' }, ['owner'])
      return { kind: 'completed', text: 'private result' }
    })
    bridge.start()
    await bridge.accept(message('one'))
    await bridge.idle()
    expect(sendText).not.toHaveBeenCalled()
    expect(store.lastDelivery()?.status).toBe('binding_changed')
    store.close()
  })

  it('recovers_pending_without_replaying_in_flight', async () => {
    const { store, bridge, continueSession } = fixture()
    store.bind(chat, session, ['owner'])
    await bridge.accept(message('unknown'))
    store.claim(store.pendingFor(session.sessionId)!.id)
    await bridge.accept(message('queued'))
    store.recoverInterrupted()
    bridge.start()
    await bridge.idle()
    expect(continueSession.mock.calls.map(call => call[1])).toEqual(['queued'])
    expect(store.deliveryStatus(chat.robotId, 'unknown')).toBe('uncertain')
    store.close()
  })
})
