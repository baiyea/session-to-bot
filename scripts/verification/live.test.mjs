import { expect, it } from 'vitest'
import { peer, replyEvidence, turnEvidence, sameBinding, withDirect } from './live.mjs'

const incoming = { conversationId: 'cid', senderId: 'user', sender: '测试', messageId: '1', text: 'echo TOKEN' }
const outgoing = { conversationId: 'cid', senderId: 'bot', sender: 'sessiontobot', messageId: '2', text: 'TOKEN' }
const conversation = { type: 'direct', chatId: 'cid' }
const messages = [outgoing, incoming]

it('pins a unique robot identity and sender in the observed private chat', () => {
  expect(peer(conversation, messages, '测试')).toEqual({ bot: 'bot', user: 'user', cid: 'cid' })
  expect(() => peer({ ...conversation, type: 'group' }, messages, '测试')).toThrow()
  expect(() => peer(conversation, [...messages, { ...outgoing, senderId: 'other' }], '测试')).toThrow()
  expect(() => peer(conversation, messages, 'wrong')).toThrow()
})

it('requires a unique exact reply in the same chat from the pinned sender', () => {
  const target = { bot: 'bot', user: 'user', cid: 'cid' }
  const check = rows => replyEvidence(rows, target, incoming.text, outgoing.text)
  expect(check(messages)).toEqual({ incoming, outgoing })
  expect(check([incoming, { ...outgoing, conversationId: 'group' }])).toBeUndefined()
  expect(check([incoming, { ...outgoing, senderId: 'other' }])).toBeUndefined()
  expect(() => check([...messages, { ...outgoing, messageId: '3' }])).toThrow()
})

it('requires the request and completed reply in one specific Codex thread and turn', () => {
  const user = { type: 'item_completed', thread_id: 't', turn_id: 'turn',
    item: { type: 'UserMessage', content: [{ text: incoming.text }] } }
  const done = { type: 'task_complete', turn_id: 'turn', last_agent_message: outgoing.text }
  const check = events => turnEvidence(events, 't', incoming.text, outgoing.text)
  expect(check([user, done])).toBe('turn')
  expect(check([{ ...user, thread_id: 'fork' }, done])).toBeUndefined()
  expect(check([user, { ...done, turn_id: 'other' }])).toBeUndefined()
  expect(() => check([user, done, done])).toThrow()
})

const initial = { id: 'b', robotId: 'r', session: { agent: 'codex', sessionId: 'original', cwd: '/work' },
  projectSessionId: 'fork', executionMode: 'project', executionRevision: 1 }

it('never overwrites a replacement binding or an intervening mode change', () => {
  expect(sameBinding(initial, { ...initial, executionRevision: 2 })).toBe(false)
  expect(sameBinding(initial, { ...initial, projectSessionId: 'other' })).toBe(false)
  expect(sameBinding(initial, { ...initial, id: 'replacement' })).toBe(false)
})

it('leaves a competing direct switch alone when the bridge rejected our revision', async () => {
  let state = initial
  const changes = []
  await expect(withDirect(initial, async () => state, async (_, mode) => {
    changes.push(mode)
    state = { ...initial, executionMode: 'direct', executionRevision: 2 }
    throw Object.assign(Error('binding_changed'), { code: 'binding_changed' })
  }, () => {})).rejects.toThrow('binding_changed')
  expect(changes).toEqual(['direct'])
})

it.each(['probe failed', 'switch acknowledgement lost'])('restores after %s', async scenario => {
  let state = initial
  async function switchMode(previous, mode) {
    expect(previous).toEqual(state)
    state = { ...state, executionMode: mode, executionRevision: state.executionRevision + 1 }
    if (mode === 'direct' && scenario.startsWith('switch')) throw Error(scenario)
  }
  await expect(withDirect(initial, async () => state, switchMode, () => { throw Error(scenario) })).rejects.toThrow(scenario)
  expect(state).toEqual({ ...initial, executionRevision: 3 })
})
