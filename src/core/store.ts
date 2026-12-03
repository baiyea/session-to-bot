import { randomUUID } from 'node:crypto';
import { chmodSync } from '../lib/fs.js';
import type { NativePath } from '../lib/path.js';
import { credentialStore } from './credentials.js';
import { DatabaseSync } from 'node:sqlite';
import { ROBOT_MESSAGE_RETENTION_MS as retentionMs } from './contracts.js';
import type {
  ChatRef,
  ExecutionMode,
  InboundMessage,
  LegacyChatBinding,
  RobotMessage,
  RobotMessageCursor,
  RobotMessagePage,
  SessionBinding,
  SessionKey,
  SessionRef,
} from './contracts.js';

export type Robot = { id: string; name: string };
export type Chat = ChatRef & {
  name: string;
  type: 'direct' | 'group';
  senders: Array<{ id: string; name: string }>;
};
type BindingSnapshot = Omit<SessionBinding, 'executionMode' | 'executionRevision'> &
  Partial<Pick<SessionBinding, 'executionMode' | 'executionRevision'>>;
type DeliveryBinding = BindingSnapshot | LegacyChatBinding;
export type Delivery = {
  id: number;
  message: InboundMessage;
  binding: DeliveryBinding;
  status: string;
  clientUserMessageId?: string;
  queueItemId?: string;
  observeUntil?: number;
};
type DeliveryRow = Omit<Delivery, 'message' | 'binding'> & { message: string; binding: string };
type SessionBindingRow = SessionRef & Omit<SessionBinding, 'session'>;
const historyPageSize = 50;
const historyPageBytes = 1024 * 1024;
const recoverable = "'pending', 'shared_submitting', 'shared_observing', 'shared_withdrawing'";

export class BindingConflictError extends Error {}

function sessionBinding(row: SessionBindingRow | undefined): SessionBinding | undefined {
  if (!row) return;
  const { id, robotId, executionMode, executionRevision, projectSessionId, ...session } = row;
  return {
    id,
    robotId,
    executionMode,
    executionRevision,
    session,
    ...(projectSessionId ? { projectSessionId } : {}),
  };
}

export function openStore(path: NativePath | ':memory:') {
  const db = new DatabaseSync(path);
  if (path !== ':memory:' && process.platform !== 'win32') chmodSync(path, 0o600);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
  `);

  function transaction<T>(action: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const sessionColumns = `id, robot_id AS robotId, agent, session_id AS sessionId, cwd,
    execution_mode AS executionMode, execution_revision AS executionRevision, project_session_id AS projectSessionId`;

  function getRobotBinding(robotId: string) {
    return sessionBinding(
      db
        .prepare(`SELECT ${sessionColumns} FROM session_bindings WHERE robot_id = ?`)
        .get(robotId) as SessionBindingRow | undefined,
    );
  }

  function getSessionBinding(key: SessionKey) {
    return sessionBinding(
      db
        .prepare(
          `SELECT ${sessionColumns} FROM session_bindings WHERE agent = ? AND session_id = ?`,
        )
        .get(key.agent, key.sessionId) as SessionBindingRow | undefined,
    );
  }

  function saveSessionBinding(robotId: string, session: SessionRef): SessionBinding {
    const existing = getRobotBinding(robotId) ?? getSessionBinding(session);
    if (existing) {
      if (
        existing.robotId !== robotId ||
        existing.session.agent !== session.agent ||
        existing.session.sessionId !== session.sessionId
      ) {
        throw new BindingConflictError(
          `绑定冲突：机器人 ${robotId} 请求会话 ${session.agent}/${session.sessionId}，已有机器人 ${existing.robotId} 与会话 ${existing.session.agent}/${existing.session.sessionId} 绑定`,
        );
      }
      return existing;
    }
    const id = randomUUID();
    db.prepare(
      'INSERT INTO session_bindings (id, robot_id, agent, session_id, cwd, chat_managed) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, robotId, session.agent, session.sessionId, session.cwd, 0);
    return { id, robotId, session, executionMode: 'direct', executionRevision: 0 };
  }

  function listLegacyChatBindings(): LegacyChatBinding[] {
    return db
      .prepare('SELECT payload FROM bindings ORDER BY robot_id, chat_id')
      .all()
      .map(row => JSON.parse(String(row.payload)));
  }

  try {
    transaction(() => {
      const migrated = db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'session_bindings'")
        .get();
      db.exec(`
    CREATE TABLE IF NOT EXISTS robots (id TEXT PRIMARY KEY, name TEXT NOT NULL, account TEXT UNIQUE NOT NULL);
    -- A pending registration can receive credentials before the robot is created.
    CREATE TABLE IF NOT EXISTS robot_credentials (robot_id TEXT PRIMARY KEY NOT NULL, payload BLOB NOT NULL);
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
      `);
      if (
        !db
          .prepare('PRAGMA table_info(robot_messages)')
          .all()
          .some(row => row.name === 'origin')
      ) {
        db.exec('ALTER TABLE robot_messages ADD COLUMN origin TEXT');
      }
      const bindingFields = new Set(
        db
          .prepare('PRAGMA table_info(session_bindings)')
          .all()
          .map(row => row.name),
      );
      if (!bindingFields.has('execution_mode'))
        db.exec(
          "ALTER TABLE session_bindings ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'direct'",
        );
      if (!bindingFields.has('execution_revision'))
        db.exec(
          'ALTER TABLE session_bindings ADD COLUMN execution_revision INTEGER NOT NULL DEFAULT 0',
        );
      if (!bindingFields.has('project_session_id'))
        db.exec('ALTER TABLE session_bindings ADD COLUMN project_session_id TEXT');
      const deliveryFields = new Set(
        db
          .prepare('PRAGMA table_info(deliveries)')
          .all()
          .map(row => row.name),
      );
      if (!deliveryFields.has('client_user_message_id'))
        db.exec('ALTER TABLE deliveries ADD COLUMN client_user_message_id TEXT');
      if (!deliveryFields.has('queue_item_id'))
        db.exec('ALTER TABLE deliveries ADD COLUMN queue_item_id TEXT');
      if (!deliveryFields.has('observe_until'))
        db.exec('ALTER TABLE deliveries ADD COLUMN observe_until INTEGER');
      if (!migrated) {
        const conflicts = new Set<string>();
        for (const binding of listLegacyChatBindings()) {
          try {
            saveSessionBinding(binding.chat.robotId, binding.session);
          } catch (error) {
            if (!(error instanceof BindingConflictError)) throw error;
            conflicts.add(error.message);
          }
        }
        if (conflicts.size) throw new BindingConflictError([...conflicts].join('\n'));
      }
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function isCurrentBinding(binding: DeliveryBinding) {
    if ('robotId' in binding) {
      const current = getRobotBinding(binding.robotId);
      return (
        current?.id === binding.id &&
        current.executionRevision === (binding.executionRevision ?? 0) &&
        current.executionMode === (binding.executionMode ?? 'direct')
      );
    }

    // Pending jobs from earlier versions carry either a chat revision or the robot binding ID.
    const current = getRobotBinding(binding.chat.robotId);
    if (
      current?.session.agent !== binding.session.agent ||
      current.session.sessionId !== binding.session.sessionId ||
      current.executionRevision !== 0
    )
      return false;
    if (current.id === binding.revision) return true;
    const legacyRoute = db
      .prepare(
        "SELECT json_extract(payload, '$.revision') AS revision FROM bindings WHERE robot_id = ? AND chat_id = ?",
      )
      .get(binding.chat.robotId, binding.chat.chatId);
    return legacyRoute?.revision === binding.revision;
  }

  function pendingRegistrationId(key: SessionKey) {
    const row = db
      .prepare('SELECT id FROM pending_registrations WHERE agent = ? AND session_id = ?')
      .get(key.agent, key.sessionId);
    return row && String(row.id);
  }

  function finish(id: number, status: string) {
    db.prepare(
      'UPDATE deliveries SET status = ?, message = NULL, binding = NULL, updated_at = ? WHERE id = ?',
    ).run(status, Date.now(), id);
  }

  function requestSharedWithdrawals(robotId?: string) {
    const statement =
      db.prepare(`UPDATE deliveries SET status = 'shared_withdrawing', updated_at = ?
      WHERE status IN ('shared_submitting', 'shared_observing') ${robotId === undefined ? '' : 'AND robot_id = ?'}`);
    if (robotId === undefined) statement.run(Date.now());
    else statement.run(Date.now(), robotId);
  }

  return {
    credentials: credentialStore(db, path),
    close() {
      db.close();
    },
    listRobots() {
      return db.prepare('SELECT id, name FROM robots ORDER BY name').all() as Robot[];
    },
    robotAccount(id: string) {
      return db.prepare('SELECT account FROM robots WHERE id = ?').get(id)?.account;
    },
    robotByAccount(account: string) {
      return db.prepare('SELECT id, name FROM robots WHERE account = ?').get(account) as
        Robot | undefined;
    },
    addRobot(robot: Robot, account: string) {
      db.prepare('INSERT INTO robots VALUES (?, ?, ?)').run(robot.id, robot.name, account);
    },
    updateRobot(robot: Robot, account: string) {
      db.prepare('UPDATE robots SET name = ?, account = ? WHERE id = ?').run(
        robot.name,
        account,
        robot.id,
      );
    },
    listChats(): Chat[] {
      const rows = db
        .prepare(
          'SELECT robot_id AS robotId, chat_id AS chatId, name, type FROM chats ORDER BY name',
        )
        .all() as Omit<Chat, 'senders'>[];
      const senders = db.prepare(
        'SELECT sender_id AS id, name FROM senders WHERE robot_id = ? AND chat_id = ? ORDER BY name',
      );
      return rows.map(row => ({
        ...row,
        senders: senders.all(row.robotId, row.chatId) as Chat['senders'],
      }));
    },
    isCurrentBinding,
    getRobotBinding,
    getSessionBinding,
    listSessionBindings(agent: SessionKey['agent']): SessionBinding[] {
      const rows = db
        .prepare(
          `SELECT ${sessionColumns} FROM session_bindings WHERE agent = ? ORDER BY session_id`,
        )
        .all(agent) as SessionBindingRow[];
      return rows.map(row => sessionBinding(row)!);
    },
    bindSession(robotId: string, session: SessionRef) {
      return transaction(() => saveSessionBinding(robotId, session));
    },
    setExecutionMode(
      robotId: string,
      bindingId: string,
      expectedRevision: number,
      mode: ExecutionMode,
      projectSessionId?: string,
    ) {
      return transaction(() => {
        const binding = getRobotBinding(robotId);
        if (!binding || binding.id !== bindingId || binding.executionRevision !== expectedRevision)
          return undefined;
        if (binding.executionMode === mode) return binding;
        if (mode === 'project' && !projectSessionId && !binding.projectSessionId) return undefined;
        requestSharedWithdrawals(robotId);
        db.prepare(
          'UPDATE session_bindings SET execution_mode = ?, project_session_id = COALESCE(?, project_session_id), execution_revision = execution_revision + 1 WHERE id = ?',
        ).run(mode, projectSessionId ?? null, bindingId);
        return getRobotBinding(robotId);
      });
    },
    pendingRegistrationId,
    reserveRegistration(key: SessionKey) {
      return transaction(() => {
        const existing = pendingRegistrationId(key);
        if (existing) return existing;
        const id = randomUUID();
        db.prepare('INSERT INTO pending_registrations VALUES (?, ?, ?)').run(
          id,
          key.agent,
          key.sessionId,
        );
        return id;
      });
    },
    provisionRobot(robot: Robot, account: string, session: SessionRef) {
      return transaction(() => {
        const binding = saveSessionBinding(robot.id, session);
        db.prepare('INSERT INTO robots VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING').run(
          robot.id,
          robot.name,
          account,
        );
        if (
          !db.prepare('SELECT 1 FROM robots WHERE id = ? AND account = ?').get(robot.id, account)
        ) {
          throw new BindingConflictError('本机机器人对应的钉钉应用已变更');
        }
        db.prepare('DELETE FROM pending_registrations WHERE agent = ? AND session_id = ?').run(
          session.agent,
          session.sessionId,
        );
        return binding;
      });
    },
    unbindSession(robotId: string, bindingId?: string) {
      return transaction(() => {
        if (bindingId !== undefined && getRobotBinding(robotId)?.id !== bindingId) return false;
        requestSharedWithdrawals(robotId);
        db.prepare('DELETE FROM session_bindings WHERE robot_id = ?').run(robotId);
        db.prepare('DELETE FROM bindings WHERE robot_id = ?').run(robotId);
        return true;
      });
    },
    accept(message: InboundMessage) {
      const { robotId, chatId } = message.chat;
      transaction(() => {
        const binding = getRobotBinding(robotId);
        const receivedAt = Date.now();
        const inserted = db
          .prepare(
            `
          INSERT INTO deliveries (robot_id, message_id, session_id, status, message, binding, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (robot_id, message_id) DO NOTHING
        `,
          )
          .run(
            robotId,
            message.messageId,
            binding?.session.sessionId ?? null,
            binding ? 'pending' : 'ignored',
            binding ? JSON.stringify(message) : null,
            binding ? JSON.stringify(binding) : null,
            receivedAt,
          );
        if (inserted.changes) {
          if (binding) {
            db.prepare(
              `INSERT INTO robot_messages
              (binding_id, delivery_id, direction, part, text, speaker, chat_name, occurred_at)
              VALUES (?, ?, 'in', 0, ?, ?, ?, ?)`,
            ).run(
              binding.id,
              inserted.lastInsertRowid,
              message.text,
              message.senderName,
              message.chatName,
              receivedAt,
            );
          }
          db.prepare(
            `
            INSERT INTO chats VALUES (?, ?, ?, ?)
            ON CONFLICT (robot_id, chat_id) DO UPDATE SET name = excluded.name
          `,
          ).run(robotId, chatId, message.chatName, message.replyTarget.type);
          db.prepare(
            `
            INSERT INTO senders VALUES (?, ?, ?, ?)
            ON CONFLICT (robot_id, chat_id, sender_id) DO UPDATE SET name = excluded.name
          `,
          ).run(robotId, chatId, message.senderId, message.senderName);
        }
      });
    },
    listRobotMessages(bindingId: string, before?: RobotMessageCursor): RobotMessagePage {
      const query =
        db.prepare(`SELECT id, direction, origin, text, speaker, chat_name AS chatName, occurred_at AS occurredAt
        FROM robot_messages WHERE binding_id = ? AND occurred_at > ?
        ${before ? 'AND (occurred_at, id) < (?, ?)' : ''}
        ORDER BY occurred_at DESC, id DESC LIMIT ?`);
      const cutoff = Date.now() - retentionMs;
      const rows = (
        before
          ? query.iterate(bindingId, cutoff, before.occurredAt, before.id, historyPageSize + 1)
          : query.iterate(bindingId, cutoff, historyPageSize + 1)
      ) as Iterable<RobotMessage>;
      const items: RobotMessage[] = [];
      let bytes = 0;
      for (const row of rows) {
        if (row.origin == null) delete row.origin;
        bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
        const last = items.at(-1);
        if (last && (bytes > historyPageBytes || items.length === historyPageSize)) {
          return { items, nextCursor: { id: last.id, occurredAt: last.occurredAt } };
        }
        items.push(row);
      }
      return { items };
    },
    recordSent(
      deliveryId: number,
      part: number,
      text: string,
      occurredAt: number,
      origin?: RobotMessage['origin'],
    ) {
      db.prepare(
        `INSERT INTO robot_messages
        (binding_id, delivery_id, direction, part, text, speaker, chat_name, occurred_at, origin)
        SELECT json_extract(d.binding, '$.bindingId'), d.id, 'out', ?, ?,
          COALESCE(r.name, '机器人'), json_extract(d.message, '$.chatName'), ?, ?
        FROM deliveries d LEFT JOIN robots r ON r.id = d.robot_id WHERE d.id = ?
        ON CONFLICT(delivery_id, direction, part) DO NOTHING`,
      ).run(part, text, occurredAt, origin ?? null, deliveryId);
    },
    purgeExpiredMessages(now: number) {
      const cutoff = now - retentionMs;
      transaction(() => {
        db.prepare('DELETE FROM robot_messages WHERE occurred_at <= ?').run(cutoff);
        db.prepare(
          `UPDATE deliveries SET status = 'expired', message = NULL, binding = NULL, updated_at = ?
          WHERE status = 'pending' AND updated_at <= ?`,
        ).run(now, cutoff);
      });
    },
    pendingSessions(): string[] {
      return db
        .prepare(
          `SELECT DISTINCT session_id FROM deliveries WHERE status IN (${recoverable})
        AND (status != 'pending' OR updated_at > ?) ORDER BY id`,
        )
        .all(Date.now() - retentionMs)
        .map(row => String(row.session_id));
    },
    pendingFor(sessionId: string): Delivery | undefined {
      const row = db
        .prepare(
          `SELECT id, message, binding, status, client_user_message_id AS clientUserMessageId,
          queue_item_id AS queueItemId, observe_until AS observeUntil FROM deliveries
        WHERE status IN (${recoverable}) AND session_id = ? AND (status != 'pending' OR updated_at > ?)
        ORDER BY status = 'pending', id LIMIT 1`,
        )
        .get(sessionId, Date.now() - retentionMs) as DeliveryRow | undefined;
      return row && { ...row, message: JSON.parse(row.message), binding: JSON.parse(row.binding) };
    },
    claim(id: number) {
      db.prepare(
        `UPDATE deliveries SET status = 'running', updated_at = ?, binding = json_set(
        binding, '$.bindingId', (SELECT id FROM session_bindings WHERE robot_id = deliveries.robot_id))
        WHERE id = ?`,
      ).run(Date.now(), id);
    },
    beginSharedSubmission(id: number, clientUserMessageId: string, observeUntil: number) {
      return (
        db
          .prepare(
            `UPDATE deliveries SET status = 'shared_submitting', client_user_message_id = ?, observe_until = ?, updated_at = ?
        WHERE id = ? AND status = 'pending'`,
          )
          .run(clientUserMessageId, observeUntil, Date.now(), id).changes === 1
      );
    },
    recordQueueReceipt(id: number, queueItemId: string) {
      db.prepare(
        `UPDATE deliveries SET queue_item_id = ?, status = CASE WHEN status = 'shared_submitting'
        THEN 'shared_observing' ELSE status END, updated_at = ? WHERE id = ?
        AND status IN ('shared_submitting', 'shared_observing', 'shared_withdrawing')
        AND (queue_item_id IS NULL OR queue_item_id = ?)`,
      ).run(queueItemId, Date.now(), id, queueItemId);
    },
    beginSharedReply(id: number, fromWithdrawal = false) {
      return (
        db
          .prepare(
            `UPDATE deliveries SET status = 'shared_sending', updated_at = ?, binding = json_set(binding, '$.bindingId', json_extract(binding, '$.id'))
        WHERE id = ? AND (status IN ('pending', 'shared_submitting', 'shared_observing') OR (? AND status = 'shared_withdrawing'))`,
          )
          .run(Date.now(), id, Number(fromWithdrawal)).changes === 1
      );
    },
    requestQueueWithdrawal(id: number) {
      db.prepare(
        `UPDATE deliveries SET status = 'shared_withdrawing', updated_at = ?
        WHERE id = ? AND status IN ('shared_submitting', 'shared_observing')`,
      ).run(Date.now(), id);
    },
    requestSharedWithdrawals,
    finish,
    recoverInterrupted() {
      db.prepare(
        "UPDATE deliveries SET status = 'uncertain', message = NULL, binding = NULL, updated_at = ? WHERE status IN ('running', 'shared_sending')",
      ).run(Date.now());
    },
    lastDelivery() {
      return db
        .prepare(
          "SELECT status, updated_at AS updatedAt FROM deliveries WHERE status != 'ignored' ORDER BY updated_at DESC, id DESC LIMIT 1",
        )
        .get() as { status: string; updatedAt: number } | undefined;
    },
    deliveryStatus(robotId: string, messageId: string) {
      return db
        .prepare('SELECT status FROM deliveries WHERE robot_id = ? AND message_id = ?')
        .get(robotId, messageId)?.status;
    },
  };
}

export type BridgeStore = ReturnType<typeof openStore>;
