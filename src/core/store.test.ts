import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { createBridge } from './bridge.js'
import { requestControl } from './control-client.js'
import { controlPaths } from './control-protocol.js'
import type { Binding, InboundMessage, SessionRef } from './contracts.js'
import { startDaemon } from './main.js'
import { openStore } from './store.js'

const session: SessionRef = { agent: 'codex', sessionId: 'work', cwd: '/work' }
const otherSession = { ...session, sessionId: 'other' }
const direct: Binding = {
  chat: { robotId: 'robot', chatId: 'direct' }, session, allowedSenderIds: ['owner'], revision: 'old-direct',
}
const group: Binding = {
  ...direct, chat: { robotId: 'robot', chatId: 'group' }, allowedSenderIds: ['member'], revision: 'old-group',
}
const directories: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function incoming(messageId: string, senderId = 'owner'): InboundMessage {
  return {
    chat: direct.chat, chatName: 'Direct', senderId, senderName: 'Owner', messageId,
    text: messageId, replyTarget: { type: 'direct', id: senderId },
  }
}

it('allows only the verified scanner’s single chat in the scanner’s organization', () => {
  const store = openStore(':memory:')
  try {
    const robot = { id: 'robot', name: 'QR bot' }
    store.provisionRobot(robot, 'app', session, { corpId: 'test-org', senderId: 'owner' })
    store.accept({ ...incoming('different-person', 'visitor'), senderCorpId: 'test-org' })
    store.accept({ ...incoming('different-company'), senderCorpId: 'other-org' })
    store.accept({
      ...incoming('group'), senderCorpId: 'test-org',
      replyTarget: { type: 'group', id: 'group' }, chat: group.chat,
    })
    store.accept({ ...incoming('trusted'), senderCorpId: 'test-org' })
    const binding = store.getSessionBinding(session)!
    expect(store.listRobotMessages(binding.id).items.map(message => message.text)).toEqual(['trusted'])
    expect(store.isCurrentBinding(store.pendingFor('work')!.binding)).toBe(true)
  } finally { store.close() }
})

it('keeps an automatically bound robot in discovery until a chat is explicitly authorized', () => {
  const store = openStore(':memory:')
  try {
    const binding = store.provisionRobot({ id: 'robot', name: 'QR bot' }, 'app', session)
    store.accept(incoming('discovery'))
    expect(store.deliveryStatus('robot', 'discovery')).toBe('ignored')
    expect(store.listChats()).toHaveLength(1)
    expect(store.hasAuthorizedChat(binding)).toBe(false)
    store.bind(direct.chat, session, ['owner'])
    store.accept(incoming('authorized'))
    expect(store.hasAuthorizedChat(binding)).toBe(true)
    expect(store.listRobotMessages(binding.id).items.map(message => message.text)).toEqual(['authorized'])
  } finally { store.close() }
})

it('archives authorized inbound messages once and excludes rejected messages', () => {
  const store = openStore(':memory:')
  try {
    store.bind(direct.chat, session, ['owner'])
    const id = store.getSessionBinding(session)!.id
    store.accept(incoming('first'))
    store.accept(incoming('first'))
    store.accept(incoming('rejected', 'another'))
    expect(store.listRobotMessages(id).items).toEqual([
      expect.objectContaining({ direction: 'in', text: 'first', chatName: 'Direct', speaker: 'Owner' }),
    ])
  } finally { store.close() }
})

it('expires messages at the exact 90-day boundary and purges queued payloads', () => {
  const store = openStore(':memory:')
  const received = Date.UTC(2026, 4, 1)
  const now = vi.spyOn(Date, 'now').mockReturnValue(received)
  try {
    store.bind(direct.chat, session, ['owner'])
    const id = store.getSessionBinding(session)!.id
    store.accept(incoming('expires'))
    now.mockReturnValue(received + 1)
    store.accept(incoming('retained'))
    now.mockReturnValue(received + 7_776_000_000)
    expect(store.listRobotMessages(id).items.map(item => item.text)).toEqual(['retained'])
    store.purgeExpiredMessages(Date.now())
    expect(store.deliveryStatus('robot', 'expires')).toBe('expired')
    expect(store.pendingFor('work')?.message.text).toBe('retained')
    now.mockReturnValue(received)
    expect(store.listRobotMessages(id).items.map(item => item.text)).toEqual(['retained'])
  } finally { store.close() }
})

it('keeps records from a previous binding out of the new binding', () => {
  const store = openStore(':memory:')
  try {
    store.bind(direct.chat, session, ['owner'])
    store.accept(incoming('old'))
    store.unbind(direct.chat)
    store.bind(direct.chat, session, ['owner'])
    store.accept(incoming('new'))
    expect(store.listRobotMessages(store.getSessionBinding(session)!.id).items.map(item => item.text)).toEqual(['new'])
  } finally { store.close() }
})

function legacyDatabase(bindings: Binding[]) {
  const directory = mkdtempSync(join(tmpdir(), 'stb-legacy-'))
  directories.push(directory)
  const path = join(directory, 'bridge.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE bindings (robot_id TEXT, chat_id TEXT, payload TEXT, PRIMARY KEY (robot_id, chat_id));
    CREATE TABLE deliveries (
      id INTEGER PRIMARY KEY, robot_id TEXT, message_id TEXT, session_id TEXT,
      status TEXT, message TEXT, binding TEXT, updated_at INTEGER,
      UNIQUE (robot_id, message_id)
    );
  `)
  for (const binding of bindings) {
    db.prepare('INSERT INTO bindings VALUES (?, ?, ?)').run(binding.chat.robotId, binding.chat.chatId, JSON.stringify(binding))
  }
  return { path, db }
}

it('migrates two authorized chats into the same session binding', () => {
  const { path, db } = legacyDatabase([direct, group])
  db.close()
  const store = openStore(path)
  try {
    const binding = store.getSessionBinding(session)
    expect(binding).toMatchObject({ robotId: 'robot', session })
    expect(store.getRobotBinding('robot')).toEqual(binding)
    expect(store.listBindings()).toEqual([direct, group])
    store.unbind(direct.chat)
    expect(store.getSessionBinding(session)).toEqual(binding)
    store.unbind(group.chat)
    expect(store.getSessionBinding(session)).toBeUndefined()
  } finally { store.close() }
})

it('rejects conflicts on either side and preserves an explicit binding after chat revocation', () => {
  const store = openStore(':memory:')
  try {
    const binding = store.bindSession('robot', session)
    expect(store.bindSession('robot', session)).toEqual(binding)
    expect(() => store.bindSession('robot', otherSession)).toThrow(/robot.*work/)
    expect(() => store.bind({ robotId: 'another', chatId: 'chat' }, session, ['owner'])).toThrow(/robot.*work/)
    expect(store.listBindings()).toEqual([])
    store.bind(direct.chat, session, ['owner'])
    store.unbind(direct.chat)
    expect(store.getSessionBinding(session)).toEqual(binding)
  } finally { store.close() }
})

it('keeps the legacy schema and routes intact when migration encounters a conflict', () => {
  const { path, db } = legacyDatabase([direct, { ...group, session: otherSession }])
  const before = db.prepare('SELECT * FROM bindings ORDER BY chat_id').all()
  try {
    expect(() => openStore(path)).toThrow(/robot.*work.*other|robot.*other.*work/)
    expect(db.prepare('SELECT * FROM bindings ORDER BY chat_id').all()).toEqual(before)
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all())
      .toEqual([{ name: 'bindings' }, { name: 'deliveries' }])
  } finally { db.close() }
})

it('reports all legacy binding conflicts through the daemon control endpoint', async () => {
  const { path, db } = legacyDatabase([
    direct, { ...group, session: otherSession },
    { ...direct, chat: { robotId: 'third', chatId: 'third' } },
  ])
  const paths = controlPaths(dirname(path))
  db.close()
  await startDaemon(paths)
  try {
    const result = await requestControl({ command: 'status' }, paths)
    expect(result).toMatchObject({ ok: false, code: 'binding_conflict' })
    if (!result.ok) {
      expect(result.message).toContain('codex/other')
      expect(result.message).toContain('third')
    }
  } finally {
    await requestControl({ command: 'shutdown' }, paths)
    await vi.waitFor(async () => {
      expect(await requestControl({ command: 'status' }, paths)).toMatchObject({ ok: false, code: 'unavailable' })
    })
  }
})

it('recovers an authorized legacy delivery and replies to its original group', async () => {
  const { path, db } = legacyDatabase([group])
  const message: InboundMessage = {
    chat: group.chat, chatName: 'Group', senderId: 'member', senderName: 'Member',
    messageId: 'queued', text: 'queued', replyTarget: { type: 'group', id: 'group' },
  }
  db.prepare('INSERT INTO deliveries VALUES (1, ?, ?, ?, ?, ?, ?, ?)')
    .run('robot', 'queued', 'work', 'pending', JSON.stringify(message), JSON.stringify(group), Date.now())
  db.close()
  const store = openStore(path)
  const sendText = vi.fn(async () => {})
  const bridge = createBridge({
    store, sendText, agent: { listSessions: async () => [], continueSession: async () => ({ kind: 'completed', text: 'reply' }) },
  })
  try {
    bridge.start()
    await bridge.idle()
    expect(sendText.mock.calls[0]?.slice(0, 3)).toEqual(['robot', message.replyTarget, 'reply'])
    expect(store.deliveryStatus('robot', 'queued')).toBe('completed')
  } finally { await bridge.stop(); store.close() }
})
