import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { ROBOT_MESSAGE_RETENTION_MS as retentionMs } from './contracts.js'
import type {
  Binding, ChatRef, InboundMessage, RobotMessage, RobotMessageCursor, RobotMessagePage,
  ScannerIdentity, SessionBinding, SessionKey, SessionRef,
} from './contracts.js'

export type Robot = { id: string; name: string }
export type Chat = ChatRef & {
  name: string
  type: 'direct' | 'group'
  senders: Array<{ id: string; name: string }>
}
type Delivery = { id: number; message: InboundMessage; binding: Binding }
type DeliveryRow = { id: number; message: string; binding: string }
type SessionBindingRow = SessionRef & { id: string; robotId: string }
const historyPageSize = 50
const historyPageBytes = 1024 * 1024

export class BindingConflictError extends Error {}

function sessionBinding(row: SessionBindingRow | undefined): SessionBinding | undefined {
  if (!row) return
  const { id, robotId, ...session } = row
  return { id, robotId, session }
}

export function openStore(path: string) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
  `)

  function transaction<T>(action: () => T): T {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  const sessionColumns = 'id, robot_id AS robotId, agent, session_id AS sessionId, cwd'

  function getRobotBinding(robotId: string) {
    return sessionBinding(db.prepare(`SELECT ${sessionColumns} FROM session_bindings WHERE robot_id = ?`)
      .get(robotId) as SessionBindingRow | undefined)
  }

  function getSessionBinding(key: SessionKey) {
    return sessionBinding(db.prepare(`SELECT ${sessionColumns} FROM session_bindings WHERE agent = ? AND session_id = ?`)
      .get(key.agent, key.sessionId) as SessionBindingRow | undefined)
  }

  function saveSessionBinding(robotId: string, session: SessionRef, chatManaged: boolean): SessionBinding {
    const existing = getRobotBinding(robotId) ?? getSessionBinding(session)
    if (existing) {
      if (existing.robotId !== robotId || existing.session.agent !== session.agent
        || existing.session.sessionId !== session.sessionId) {
        throw new BindingConflictError(
          `绑定冲突：机器人 ${robotId} 请求会话 ${session.agent}/${session.sessionId}，已有机器人 ${existing.robotId} 与会话 ${existing.session.agent}/${existing.session.sessionId} 绑定`,
        )
      }
      if (!chatManaged) db.prepare('UPDATE session_bindings SET chat_managed = 0 WHERE id = ?').run(existing.id)
      return existing
    }
    const id = randomUUID()
    db.prepare('INSERT INTO session_bindings VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, robotId, session.agent, session.sessionId, session.cwd, Number(chatManaged))
    return { id, robotId, session }
  }

  function listBindings(): Binding[] {
    return db.prepare('SELECT payload FROM bindings ORDER BY robot_id, chat_id').all()
      .map(row => JSON.parse(String(row.payload)))
  }

  try {
    transaction(() => {
      const migrated = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'session_bindings'").get()
      db.exec(`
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
    CREATE TABLE IF NOT EXISTS session_bindings (
      id TEXT PRIMARY KEY, robot_id TEXT NOT NULL UNIQUE, agent TEXT NOT NULL,
      session_id TEXT NOT NULL, cwd TEXT NOT NULL, chat_managed INTEGER NOT NULL,
      UNIQUE (agent, session_id)
    );
    CREATE TABLE IF NOT EXISTS binding_scanners (
      binding_id TEXT PRIMARY KEY, corp_id TEXT NOT NULL, sender_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pending_registrations (
      id TEXT PRIMARY KEY, agent TEXT NOT NULL, session_id TEXT NOT NULL, UNIQUE (agent, session_id)
    );
    CREATE TABLE IF NOT EXISTS robot_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, binding_id TEXT NOT NULL, delivery_id INTEGER NOT NULL,
      direction TEXT NOT NULL, part INTEGER NOT NULL, text TEXT NOT NULL,
      speaker TEXT NOT NULL, chat_name TEXT NOT NULL, occurred_at INTEGER NOT NULL,
      UNIQUE(delivery_id, direction, part)
    );
    CREATE INDEX IF NOT EXISTS robot_messages_history ON robot_messages(binding_id, occurred_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS robot_messages_expiry ON robot_messages(occurred_at);
      `)
      if (!migrated) {
        const conflicts = new Set<string>()
        for (const binding of listBindings()) {
          try {
            saveSessionBinding(binding.chat.robotId, binding.session, true)
          } catch (error) {
            if (!(error instanceof BindingConflictError)) throw error
            conflicts.add(error.message)
          }
        }
        if (conflicts.size) throw new BindingConflictError([...conflicts].join('\n'))
      }
    })
  } catch (error) {
    db.close()
    throw error
  }

  function getBinding(chat: ChatRef): Binding | undefined {
    const row = db.prepare('SELECT payload FROM bindings WHERE robot_id = ? AND chat_id = ?').get(chat.robotId, chat.chatId)
    return row ? JSON.parse(String(row.payload)) : undefined
  }

  function isCurrentBinding(binding: Binding) {
    const current = getRobotBinding(binding.chat.robotId)
    const route = getBinding(binding.chat)
    return current?.session.agent === binding.session.agent && current.session.sessionId === binding.session.sessionId
      && (route ? route.revision === binding.revision
        : current.id === binding.revision && !!verifiedScanner(current.id))
  }

  function verifiedScanner(bindingId: string) {
    return db.prepare('SELECT corp_id AS corpId, sender_id AS senderId FROM binding_scanners WHERE binding_id = ?')
      .get(bindingId) as ScannerIdentity | undefined
  }

  function pendingRegistrationId(key: SessionKey) {
    const row = db.prepare('SELECT id FROM pending_registrations WHERE agent = ? AND session_id = ?')
      .get(key.agent, key.sessionId)
    return row && String(row.id)
  }

  function finish(id: number, status: string) {
    db.prepare('UPDATE deliveries SET status = ?, message = NULL, binding = NULL, updated_at = ? WHERE id = ?')
      .run(status, Date.now(), id)
  }

  return {
    close() { db.close() },
    listRobots() { return db.prepare('SELECT id, name FROM robots ORDER BY name').all() as Robot[] },
    robotAccount(id: string) { return db.prepare('SELECT account FROM robots WHERE id = ?').get(id)?.account },
    robotByAccount(account: string) {
      return db.prepare('SELECT id, name FROM robots WHERE account = ?').get(account) as Robot | undefined
    },
    addRobot(robot: Robot, account: string) {
      db.prepare('INSERT INTO robots VALUES (?, ?, ?)').run(robot.id, robot.name, account)
    },
    updateRobot(robot: Robot, account: string) { db.prepare('UPDATE robots SET name = ?, account = ? WHERE id = ?').run(robot.name, account, robot.id) },
    listChats(): Chat[] {
      const rows = db.prepare('SELECT robot_id AS robotId, chat_id AS chatId, name, type FROM chats ORDER BY name').all() as Omit<Chat, 'senders'>[]
      const senders = db.prepare('SELECT sender_id AS id, name FROM senders WHERE robot_id = ? AND chat_id = ? ORDER BY name')
      return rows.map(row => ({ ...row, senders: senders.all(row.robotId, row.chatId) as Chat['senders'] }))
    },
    listBindings, getBinding, isCurrentBinding, getRobotBinding, getSessionBinding,
    listSessionBindings(agent: SessionKey['agent']): SessionBinding[] {
      const rows = db.prepare(`SELECT ${sessionColumns} FROM session_bindings WHERE agent = ? ORDER BY session_id`)
        .all(agent) as SessionBindingRow[]
      return rows.map(row => sessionBinding(row)!)
    },
    bindSession(robotId: string, session: SessionRef) {
      return transaction(() => saveSessionBinding(robotId, session, false))
    },
    pendingRegistrationId,
    reserveRegistration(key: SessionKey) {
      return transaction(() => {
        const existing = pendingRegistrationId(key)
        if (existing) return existing
        const id = randomUUID()
        db.prepare('INSERT INTO pending_registrations VALUES (?, ?, ?)').run(id, key.agent, key.sessionId)
        return id
      })
    },
    provisionRobot(robot: Robot, account: string, session: SessionRef, scanner?: ScannerIdentity) {
      return transaction(() => {
        const binding = saveSessionBinding(robot.id, session, false)
        db.prepare('INSERT INTO robots VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING').run(robot.id, robot.name, account)
        if (!db.prepare('SELECT 1 FROM robots WHERE id = ? AND account = ?').get(robot.id, account)) {
          throw new BindingConflictError('本机机器人对应的钉钉应用已变更')
        }
        if (scanner) {
          db.prepare('INSERT INTO binding_scanners VALUES (?, ?, ?)').run(binding.id, scanner.corpId, scanner.senderId)
        }
        db.prepare('DELETE FROM pending_registrations WHERE agent = ? AND session_id = ?').run(session.agent, session.sessionId)
        return binding
      })
    },
    hasAuthorizedChat(binding: SessionBinding) {
      return !!verifiedScanner(binding.id) || !!db.prepare('SELECT 1 FROM bindings WHERE robot_id = ?').get(binding.robotId)
    },
    bind(chat: ChatRef, session: SessionRef, allowedSenderIds: string[]): Binding {
      return transaction(() => {
        saveSessionBinding(chat.robotId, session, true)
        const binding = { chat, session, allowedSenderIds, revision: randomUUID() }
        db.prepare('INSERT OR REPLACE INTO bindings VALUES (?, ?, ?)').run(chat.robotId, chat.chatId, JSON.stringify(binding))
        return binding
      })
    },
    unbind(chat: ChatRef) {
      transaction(() => {
        const removed = db.prepare('DELETE FROM bindings WHERE robot_id = ? AND chat_id = ?').run(chat.robotId, chat.chatId)
        if (removed.changes) {
          db.prepare(`DELETE FROM session_bindings WHERE robot_id = ? AND chat_managed = 1
            AND NOT EXISTS (SELECT 1 FROM bindings WHERE robot_id = ?)`).run(chat.robotId, chat.robotId)
        }
      })
    },
    accept(message: InboundMessage) {
      const { robotId, chatId } = message.chat
      transaction(() => {
        const route = getBinding(message.chat)
        const ownership = getRobotBinding(robotId)
        let permitted: Binding | undefined
        if (ownership && route?.session.agent === ownership.session.agent && route.session.sessionId === ownership.session.sessionId
          && route.allowedSenderIds.includes(message.senderId)) permitted = route
        if (ownership && !route && message.replyTarget.type === 'direct') {
          const scanner = verifiedScanner(ownership.id)
          if (scanner && scanner.corpId === message.senderCorpId && scanner.senderId === message.senderId) {
            permitted = { chat: message.chat, session: ownership.session, allowedSenderIds: [scanner.senderId], revision: ownership.id }
          }
        }
        const receivedAt = Date.now()
        const inserted = db.prepare(`
          INSERT INTO deliveries (robot_id, message_id, session_id, status, message, binding, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (robot_id, message_id) DO NOTHING
        `).run(robotId, message.messageId, permitted?.session.sessionId ?? null, permitted ? 'pending' : 'ignored',
          permitted ? JSON.stringify(message) : null, permitted ? JSON.stringify(permitted) : null, receivedAt)
        if (inserted.changes) {
          if (permitted && ownership) {
            db.prepare(`INSERT INTO robot_messages
              (binding_id, delivery_id, direction, part, text, speaker, chat_name, occurred_at)
              VALUES (?, ?, 'in', 0, ?, ?, ?, ?)`)
              .run(ownership.id, inserted.lastInsertRowid, message.text, message.senderName, message.chatName, receivedAt)
          }
          db.prepare(`
            INSERT INTO chats VALUES (?, ?, ?, ?)
            ON CONFLICT (robot_id, chat_id) DO UPDATE SET name = excluded.name
          `).run(robotId, chatId, message.chatName, message.replyTarget.type)
          db.prepare(`
            INSERT INTO senders VALUES (?, ?, ?, ?)
            ON CONFLICT (robot_id, chat_id, sender_id) DO UPDATE SET name = excluded.name
          `).run(robotId, chatId, message.senderId, message.senderName)
        }
      })
    },
    listRobotMessages(bindingId: string, before?: RobotMessageCursor): RobotMessagePage {
      const query = db.prepare(`SELECT id, direction, text, speaker, chat_name AS chatName, occurred_at AS occurredAt
        FROM robot_messages WHERE binding_id = ? AND occurred_at > ?
        ${before ? 'AND (occurred_at, id) < (?, ?)' : ''}
        ORDER BY occurred_at DESC, id DESC LIMIT ?`)
      const cutoff = Date.now() - retentionMs
      const rows = (before ? query.iterate(bindingId, cutoff, before.occurredAt, before.id, historyPageSize + 1)
        : query.iterate(bindingId, cutoff, historyPageSize + 1)) as Iterable<RobotMessage>
      const items: RobotMessage[] = []
      let bytes = 0
      for (const row of rows) {
        bytes += Buffer.byteLength(JSON.stringify(row)) + 1
        const last = items.at(-1)
        if (last && (bytes > historyPageBytes || items.length === historyPageSize)) {
          return { items, nextCursor: { id: last.id, occurredAt: last.occurredAt } }
        }
        items.push(row)
      }
      return { items }
    },
    recordSent(deliveryId: number, part: number, text: string, occurredAt: number) {
      db.prepare(`INSERT INTO robot_messages
        (binding_id, delivery_id, direction, part, text, speaker, chat_name, occurred_at)
        SELECT json_extract(d.binding, '$.bindingId'), d.id, 'out', ?, ?,
          COALESCE(r.name, '机器人'), json_extract(d.message, '$.chatName'), ?
        FROM deliveries d LEFT JOIN robots r ON r.id = d.robot_id WHERE d.id = ?
        ON CONFLICT(delivery_id, direction, part) DO NOTHING`).run(part, text, occurredAt, deliveryId)
    },
    purgeExpiredMessages(now: number) {
      const cutoff = now - retentionMs
      transaction(() => {
        db.prepare('DELETE FROM robot_messages WHERE occurred_at <= ?').run(cutoff)
        db.prepare(`UPDATE deliveries SET status = 'expired', message = NULL, binding = NULL, updated_at = ?
          WHERE status = 'pending' AND updated_at <= ?`).run(now, cutoff)
      })
    },
    pendingSessions(): string[] {
      return db.prepare("SELECT DISTINCT session_id FROM deliveries WHERE status = 'pending' AND updated_at > ? ORDER BY id")
        .all(Date.now() - retentionMs).map(row => String(row.session_id))
    },
    pendingFor(sessionId: string): Delivery | undefined {
      const row = db.prepare(`SELECT id, message, binding FROM deliveries
        WHERE status = 'pending' AND session_id = ? AND updated_at > ? ORDER BY id LIMIT 1`)
        .get(sessionId, Date.now() - retentionMs) as DeliveryRow | undefined
      return row && { id: row.id, message: JSON.parse(row.message), binding: JSON.parse(row.binding) }
    },
    claim(id: number) {
      db.prepare(`UPDATE deliveries SET status = 'running', updated_at = ?, binding = json_set(
        binding, '$.bindingId', (SELECT id FROM session_bindings WHERE robot_id = deliveries.robot_id))
        WHERE id = ?`).run(Date.now(), id)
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
