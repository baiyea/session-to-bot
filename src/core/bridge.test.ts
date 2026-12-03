import { describe, expect, it, vi } from 'vitest'
import { createBridge } from './bridge.js'
import { openStore } from './store.js'
import type { DesktopQueueAdapter, InboundMessage, TurnResult } from './contracts.js'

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

it.each(['ready', 'policy_unverified'] as const)('checks the recovered original turn before replying to its group (%s)', async readiness => {
  const store = openStore(':memory:')
  const binding = store.bindSession(chat.robotId, session)
  store.setExecutionMode(chat.robotId, binding.id, 0, 'desktop-queue')
  store.accept(message('recover'))
  const { id } = store.pendingFor(session.sessionId)!
  store.beginSharedSubmission(id, 'client', Date.now()+5000)
  store.recoverInterrupted()
  const desktopQueue: DesktopQueueAdapter = {
    check: vi.fn(async () => readiness), submit: vi.fn(async () => ({ kind: 'accepted', queueItemId: 'queue' } as const)),
    observe: vi.fn(async () => ({ kind: 'completed', turnId: 'turn', text: 'shared reply' } as const)),
    withdraw: async () => 'unconfirmed',
  }
  const sendText = vi.fn<Parameters<typeof createBridge>[0]['sendText']>(async (_robot, _target, text, _current, onSent) => {
    onSent(0, text, Date.now())
  })
  const continueSession = vi.fn<() => Promise<TurnResult>>()
  const bridge = createBridge({ store, agent: { listSessions: async () => [], continueSession }, desktopQueue, sendText })
  try {
    bridge.start()
    await bridge.idle()
    expect(desktopQueue.submit).not.toHaveBeenCalled()
    expect(continueSession).not.toHaveBeenCalled()
    expect(desktopQueue.observe).toHaveBeenCalledWith(expect.objectContaining({ clientUserMessageId: 'client' }), expect.anything())
    expect(desktopQueue.check).toHaveBeenCalledWith(session, expect.anything(), 'turn')
    expect(sendText).toHaveBeenCalledWith('robot', { type: 'group', id: 'group' },
      readiness === 'ready' ? 'shared reply' : '本次结果未知，请在桌面查看。', expect.any(Function), expect.any(Function))
    expect(store.deliveryStatus('robot', 'recover')).toBe(readiness === 'ready' ? 'completed' : 'uncertain')
    expect(store.listRobotMessages(binding.id).items[0].origin).toBe(readiness === 'ready' ? 'agent' : 'system')
  } finally { await bridge.stop(); store.close() }
})

describe('message bridge', () => {
  it('ignores_duplicate_events and discovers unbound chats', async () => {
    const { store, bridge, continueSession, sendText } = fixture()
    bridge.start()
    await bridge.accept(message('announce'))
    expect(store.listChats()[0]?.senders).toEqual([{ id: 'owner', name: 'owner' }])
    store.bindSession(chat.robotId, session)
    await Promise.all([bridge.accept(message('one')), bridge.accept(message('one'))])
    await bridge.idle()
    expect(continueSession).toHaveBeenCalledTimes(1)
    expect(sendText).toHaveBeenCalledWith('robot', { type: 'group', id: 'group' }, 'reply', expect.any(Function), expect.any(Function))
    store.close()
  })

  it('reports a competing writer to the original chat without changing its binding', async () => {
    const { store, bridge, continueSession, sendText } = fixture()
    try {
      const binding = store.bindSession(chat.robotId, session)
      continueSession.mockResolvedValue({ kind: 'session_in_use' })
      bridge.start()
      await bridge.accept(message('writer-in-use'))
      await bridge.idle()
      expect(sendText).toHaveBeenCalledWith(
        chat.robotId, { type: 'group', id: chat.chatId },
        expect.stringContaining('释放该会话后重新发送'), expect.any(Function), expect.any(Function),
      )
      expect(store.deliveryStatus(chat.robotId, 'writer-in-use')).toBe('session_in_use')
      expect(store.getRobotBinding(chat.robotId)).toEqual(binding)
    } finally {
      await bridge.stop()
      store.close()
    }
  })

  it('serializes messages to the same session from different senders', async () => {
    const { store, bridge, continueSession, sendText } = fixture()
    store.bindSession(chat.robotId, session)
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
    expect(continueSession).toHaveBeenCalledTimes(3)
    expect(sendText).toHaveBeenCalledTimes(3)
    store.close()
  })

  it('holds recovered messages until their robot can reply', async () => {
    let connected = false
    const { store, bridge, continueSession, sendText } = fixture(() => connected)
    store.bindSession(chat.robotId, session)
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
    store.bindSession(chat.robotId, session)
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
    store.bindSession(chat.robotId, session)
    continueSession.mockImplementation(async () => {
      store.unbindSession(chat.robotId)
      store.bindSession(chat.robotId, { ...session, sessionId: 'new' })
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
    store.bindSession(chat.robotId, session)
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

  it('archives confirmed chunks even if a later send fails', async () => {
    const store = openStore(':memory:')
    store.bindSession(chat.robotId, session)
    const bridge = createBridge({
      store,
      agent: { listSessions: async () => [], continueSession: async () => ({ kind: 'completed', text: 'full reply' }) },
      async sendText(_robot, _target, _text, _current, onSent) {
        onSent(0, 'confirmed chunk', Date.now())
        throw new Error('next chunk failed')
      },
    })
    try {
      bridge.start()
      await bridge.accept(message('question'))
      await bridge.idle()
      const archived = store.listRobotMessages(store.getSessionBinding(session)!.id).items
      expect(archived[0].origin).toBe('agent')
      expect(archived.map(item => [item.direction, item.text])).toEqual([
        ['out', 'confirmed chunk'], ['in', 'question'],
      ])
      expect(store.lastDelivery()?.status).toBe('reply_failed')
    } finally { await bridge.stop(); store.close() }
  })

  it('marks a confirmed send with a failed archive as uncertain and does not replay it', async () => {
    const store = openStore(':memory:')
    store.bindSession(chat.robotId, session)
    const continueSession = vi.fn(async (): Promise<TurnResult> => ({ kind: 'completed', text: 'reply' }))
    const archive = vi.spyOn(store, 'recordSent').mockImplementation(() => { throw new Error('disk full') })
    const bridge = createBridge({
      store, agent: { listSessions: async () => [], continueSession },
      async sendText(_robot, _target, text, _current, onSent) { onSent(0, text, Date.now()) },
    })
    try {
      bridge.start()
      await bridge.accept(message('question'))
      await bridge.idle()
      expect(store.deliveryStatus(chat.robotId, 'question')).toBe('uncertain')
      await bridge.stop()
      store.recoverInterrupted()
      bridge.start()
      await bridge.idle()
      expect(continueSession).toHaveBeenCalledOnce()
    } finally { archive.mockRestore(); await bridge.stop(); store.close() }
  })
})
