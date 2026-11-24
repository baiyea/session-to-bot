import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { Binding, ChatRef, InboundMessage, SessionRef } from './contracts.js'

export type Robot = { id: string; name: string }
export type Chat = ChatRef & {
  name: string
  type: 'direct' | 'group'
  senders: Array<{ id: string; name: string }>
}
type Delivery = { id: number; message: InboundMessage; binding: Binding }
type DeliveryRow = { id: number; message: string; binding: string }

export function openStore(path: string) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS robots (id TEXT PRIMARY KEY, name TEXT NOT NULL, account TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS chats (
      robot_id TEXT NOT NULL, chat_id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
      PRIMARY KEY (robot_id, chat_id)
    );
    CREATE TABLE IF NOT EXISTS senders (
      robot_id TEXT NOT NULL, chat_id TEXT NOT NULL, sender_id TEXT NOT NULL, name TEXT NOT NULL,
      PRIMARY KEY (robot_id, chat_id, sender_id)
    );
    CREATE TABLE IF NOT EXISTS bindings (
      robot_id TEXT NOT NULL, chat_id TEXT NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY (robot_id, chat_id)
    );
    CREATE TABLE IF NOT EXISTS deliveries (
      id INTEGER PRIMARY KEY, robot_id TEXT NOT NULL, message_id TEXT NOT NULL, session_id TEXT,
      status TEXT NOT NULL, message TEXT, binding TEXT, updated_at INTEGER NOT NULL,
      UNIQUE (robot_id, message_id)
    );
    CREATE INDEX IF NOT EXISTS pending_deliveries ON deliveries(status, session_id, id);
  `)

  function getBinding(chat: ChatRef): Binding | undefined {
    const row = db.prepare('SELECT payload FROM bindings WHERE robot_id = ? AND chat_id = ?').get(chat.robotId, chat.chatId)
    return row ? JSON.parse(String(row.payload)) : undefined
  }

  function finish(id: number, status: string) {
    db.prepare('UPDATE deliveries SET status = ?, message = NULL, binding = NULL, updated_at = ? WHERE id = ?')
      .run(status, Date.now(), id)
  }

  return {
    close() { db.close() },
    listRobots() { return db.prepare('SELECT id, name FROM robots ORDER BY name').all() as Robot[] },
    robotAccount(id: string) { return db.prepare('SELECT account FROM robots WHERE id = ?').get(id)?.account },
    addRobot(robot: Robot, account: string) {
      db.prepare('INSERT INTO robots VALUES (?, ?, ?)').run(robot.id, robot.name, account)
    },
    updateRobot(robot: Robot, account: string) { db.prepare('UPDATE robots SET name = ?, account = ? WHERE id = ?').run(robot.name, account, robot.id) },
    listChats(): Chat[] {
      const rows = db.prepare('SELECT robot_id AS robotId, chat_id AS chatId, name, type FROM chats ORDER BY name').all() as Omit<Chat, 'senders'>[]
      const senders = db.prepare('SELECT sender_id AS id, name FROM senders WHERE robot_id = ? AND chat_id = ? ORDER BY name')
      return rows.map(row => ({ ...row, senders: senders.all(row.robotId, row.chatId) as Chat['senders'] }))
    },
    listBindings(): Binding[] {
      return db.prepare('SELECT payload FROM bindings ORDER BY robot_id, chat_id').all()
        .map(row => JSON.parse(String(row.payload)))
    },
    getBinding,
    bind(chat: ChatRef, session: SessionRef, allowedSenderIds: string[]): Binding {
      const binding = { chat, session, allowedSenderIds, revision: randomUUID() }
      db.prepare('INSERT OR REPLACE INTO bindings VALUES (?, ?, ?)').run(chat.robotId, chat.chatId, JSON.stringify(binding))
      return binding
    },
    unbind(chat: ChatRef) {
      db.prepare('DELETE FROM bindings WHERE robot_id = ? AND chat_id = ?').run(chat.robotId, chat.chatId)
    },
    accept(message: InboundMessage) {
      const { robotId, chatId } = message.chat
      db.exec('BEGIN IMMEDIATE')
      try {
        const binding = getBinding(message.chat)
        const permitted = binding?.allowedSenderIds.includes(message.senderId) ? binding : undefined
        const inserted = db.prepare(`
          INSERT INTO deliveries (robot_id, message_id, session_id, status, message, binding, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (robot_id, message_id) DO NOTHING
        `).run(robotId, message.messageId, permitted?.session.sessionId ?? null, permitted ? 'pending' : 'ignored',
          permitted ? JSON.stringify(message) : null, permitted ? JSON.stringify(permitted) : null, Date.now())
        if (inserted.changes) {
          db.prepare(`
            INSERT INTO chats VALUES (?, ?, ?, ?)
            ON CONFLICT (robot_id, chat_id) DO UPDATE SET name = excluded.name
          `).run(robotId, chatId, message.chatName, message.replyTarget.type)
          db.prepare(`
            INSERT INTO senders VALUES (?, ?, ?, ?)
            ON CONFLICT (robot_id, chat_id, sender_id) DO UPDATE SET name = excluded.name
          `).run(robotId, chatId, message.senderId, message.senderName)
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
    pendingSessions(): string[] {
      return db.prepare("SELECT DISTINCT session_id FROM deliveries WHERE status = 'pending' ORDER BY id")
        .all().map(row => String(row.session_id))
    },
    pendingFor(sessionId: string): Delivery | undefined {
      const row = db.prepare("SELECT id, message, binding FROM deliveries WHERE status = 'pending' AND session_id = ? ORDER BY id LIMIT 1")
        .get(sessionId) as DeliveryRow | undefined
      return row && { id: row.id, message: JSON.parse(row.message), binding: JSON.parse(row.binding) }
    },
    claim(id: number) {
      db.prepare("UPDATE deliveries SET status = 'running', updated_at = ? WHERE id = ?").run(Date.now(), id)
    },
    finish,
    recoverInterrupted() {
      db.prepare("UPDATE deliveries SET status = 'uncertain', message = NULL, binding = NULL, updated_at = ? WHERE status = 'running'").run(Date.now())
    },
    lastDelivery() {
      return db.prepare("SELECT status, updated_at AS updatedAt FROM deliveries WHERE status != 'ignored' ORDER BY updated_at DESC, id DESC LIMIT 1").get() as
        { status: string; updatedAt: number } | undefined
    },
    deliveryStatus(robotId: string, messageId: string) {
      return db.prepare('SELECT status FROM deliveries WHERE robot_id = ? AND message_id = ?').get(robotId, messageId)?.status
    },
  }
}

export type BridgeStore = ReturnType<typeof openStore>
