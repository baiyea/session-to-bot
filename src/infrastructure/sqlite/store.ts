import { workerKey, BindingConflictError } from '../../lib/identity.js';
import { migrateV1 } from './migrate-v1.js';
import type { Delivery, Robot, Payload, Outcome } from '../../core/ports.js';
import { randomUUID } from 'node:crypto';
import { chmodSync } from '../../lib/fs.js';
import type { NativePath } from '../../lib/path.js';
import { credentialStore } from './credentials.js';
import { windowedReplies } from './windowed-replies.js';
import { DatabaseSync } from 'node:sqlite';
import { ROBOT_MESSAGE_RETENTION_MS as retentionMs } from '../../lib/identity.js';
import type {
  ChatRef,
  InboundMessage,
  LegacyChatBinding,
  RobotMessage,
  RobotMessageCursor,
  RobotMessagePage,
  SessionBinding,
  SessionKey,
  SessionRef,
} from '../../core/models.js';

export type { Robot };
export type Chat = ChatRef & {
  name: string;
  type: 'direct' | 'group';
  senders: Array<{ id: string; name: string }>;
};
type BindingSnapshot = Omit<SessionBinding, 'executionMode' | 'executionRevision'> &
  Partial<Pick<SessionBinding, 'executionMode' | 'executionRevision'>>;
type DeliveryBinding = BindingSnapshot | LegacyChatBinding;
type SessionBindingRow = SessionRef & Omit<SessionBinding, 'session'>;
const historyPageSize = 50;
const historyPageBytes = 1024 * 1024;
const recoverable = "'pending','executing','cancelling','reply_ready'";

export { BindingConflictError };

function sessionBinding(row: SessionBindingRow | undefined): SessionBinding | undefined {
  if (!row) return;
  const { id, robotId, executionMode, executionRevision, ...session } = row;
  return {
    id,
    robotId,
    executionMode,
    executionRevision,
    session,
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
    execution_mode AS executionMode, execution_revision AS executionRevision`;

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

  function saveSessionBinding(
    robotId: string,
    session: SessionRef,
    executionMode: string,
  ): SessionBinding {
    const existing = getRobotBinding(robotId) ?? getSessionBinding(session);
    if (existing) {
      if (
        existing.robotId !== robotId ||
        existing.session.agent !== session.agent ||
        existing.session.sessionId !== session.sessionId ||
        existing.session.cwd !== session.cwd ||
        existing.executionMode !== executionMode
      ) {
        throw new BindingConflictError(
          `绑定冲突：机器人 ${robotId} 请求会话 ${session.agent}/${session.sessionId}，已有机器人 ${existing.robotId} 与会话 ${existing.session.agent}/${existing.session.sessionId} 绑定`,
        );
      }
      return existing;
    }
    const id = randomUUID();

    db.prepare(
      'INSERT INTO session_bindings (id, robot_id, agent, session_id, cwd, chat_managed, execution_mode) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(id, robotId, session.agent, session.sessionId, session.cwd, 0, executionMode);
    return { id, robotId, session, executionMode, executionRevision: 0 };
  }

  const credentials = credentialStore(db, path);
  try {
    transaction(() => {
      migrateV1(db, credentials, saveSessionBinding, getRobotBinding);
      if (
        !db
          .prepare('PRAGMA table_info(robot_messages)')
          .all()
          .some(c => c.name === 'delivery_state')
      )
        db.exec('ALTER TABLE robot_messages ADD COLUMN delivery_state TEXT');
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
        current.session.cwd === binding.session.cwd &&
        workerKey(current.session) === workerKey(binding.session) &&
        current.executionRevision === binding.executionRevision &&
        current.executionMode === binding.executionMode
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
    if (status === 'held') {
      db.prepare("UPDATE deliveries SET status='held' WHERE id=?").run(id);
      return;
    }
    db.prepare(
      'UPDATE deliveries SET status = ?, message = NULL, binding = NULL, checkpoint=NULL,result=NULL, updated_at = ? WHERE id = ?',
    ).run(status, Date.now(), id);
  }

  function requestCancellations(robotId?: string) {
    const statement = db.prepare(`UPDATE deliveries SET status = 'cancelling', updated_at = ?
      WHERE status='executing' ${robotId === undefined ? '' : 'AND robot_id = ?'}`);
    if (robotId === undefined) statement.run(Date.now());
    else statement.run(Date.now(), robotId);
  }

  const windowed = windowedReplies(db, credentials, transaction, isCurrentBinding, finish);
  return {
    credentials,
    windowed,
    cursors: {
      read(robotId: string) {
        return String(credentials.read('cursor:' + robotId)?.cursor ?? '');
      },
      write(robotId: string, cursor: string) {
        credentials.write('cursor:' + robotId, { cursor });
      },
    },
    verify() {
      if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok')
        throw new Error('桥接数据库校验失败');
      credentials.verify();
    },
    close() {
      db.close();
    },
    listRobots() {
      return db
        .prepare('SELECT id,name,channel_id AS channelId FROM robots ORDER BY name')
        .all() as Robot[];
    },
    robotAccount(id: string) {
      return db.prepare('SELECT account FROM robots WHERE id = ?').get(id)?.account;
    },
    robotByAccount(account: string, channelId: string) {
      return db
        .prepare(
          'SELECT id,name,channel_id AS channelId FROM robots WHERE account = ? AND channel_id=?',
        )
        .get(account, channelId) as Robot | undefined;
    },
    addRobot(robot: Robot, account: string, secret?: Payload) {
      transaction(() => {
        db.prepare('INSERT INTO robots VALUES(?,?,?,?)').run(
          robot.id,
          robot.name,
          account,
          robot.channelId,
        );
        if (secret) credentials.write(robot.id, secret);
      });
    },
    updateRobot(robot: Robot, account: string, secret?: Payload) {
      transaction(() => {
        if (
          !db
            .prepare('UPDATE robots SET name=? WHERE id=? AND account=? AND channel_id=?')
            .run(robot.name, robot.id, account, robot.channelId).changes
        )
          throw new BindingConflictError('身份已变更');
        if (secret) credentials.write(robot.id, secret);
      });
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
    listSessionBindings(agent?: string): SessionBinding[] {
      const rows = db
        .prepare(
          `SELECT ${sessionColumns} FROM session_bindings WHERE (? IS NULL OR agent=?) ORDER BY session_id`,
        )
        .all(agent ?? null, agent ?? null) as SessionBindingRow[];
      return rows.map(row => sessionBinding(row)!);
    },
    bindSession(robotId: string, session: SessionRef, mode: string) {
      return transaction(() => saveSessionBinding(robotId, session, mode));
    },
    pendingRegistrationId,
    registrationChannel(id: string) {
      const row = db
        .prepare('SELECT channel_id,new_only FROM pending_registrations WHERE id=?')
        .get(id);
      return row && { channelId: String(row.channel_id), newOnly: !!row.new_only };
    },
    releaseRegistration(id: string) {
      db.prepare('DELETE FROM pending_registrations WHERE id = ?').run(id);
    },
    registrationCwd(id: string) {
      return db.prepare('SELECT cwd FROM registration_directories WHERE id = ?').get(id)?.cwd as
        string | undefined;
    },
    setRegistrationCwd(id: string, cwd: string) {
      db.prepare('INSERT OR REPLACE INTO registration_directories (id, cwd) VALUES (?, ?)').run(
        id,
        cwd,
      );
    },
    reserveRegistration(key: SessionKey, channelId: string, newOnly: boolean) {
      return transaction(() => {
        const existing = pendingRegistrationId(key);
        if (existing) {
          const old = db
            .prepare('SELECT channel_id,new_only FROM pending_registrations WHERE id=?')
            .get(existing)!;
          if (old.channel_id === channelId && !old.new_only && newOnly) {
            db.prepare('UPDATE pending_registrations SET new_only=1 WHERE id=?').run(existing);
            return existing;
          }
          if (old.channel_id !== channelId || Number(old.new_only) !== Number(newOnly))
            throw new BindingConflictError('请先处理原接入请求');
          return existing;
        }
        const id = randomUUID();
        db.prepare(
          'INSERT INTO pending_registrations (id,agent,session_id,channel_id,new_only) VALUES (?,?,?,?,?)',
        ).run(id, key.agent, key.sessionId, channelId, Number(newOnly));
        return id;
      });
    },
    provisionRobot(
      robot: Robot,
      account: string,
      session: SessionRef,
      mode: string,
      secret?: Payload,
    ) {
      return transaction(() => {
        const binding = saveSessionBinding(robot.id, session, mode);
        db.prepare('INSERT INTO robots VALUES (?, ?, ?,?) ON CONFLICT(id) DO NOTHING').run(
          robot.id,
          robot.name,
          account,
          robot.channelId,
        );
        if (
          !db
            .prepare('SELECT 1 FROM robots WHERE id = ? AND account = ? AND channel_id=?')
            .get(robot.id, account, robot.channelId)
        ) {
          throw new BindingConflictError('机器人对应的应用已变更');
        }
        if (secret) credentials.write(robot.id, secret);
        db.prepare('DELETE FROM pending_registrations WHERE agent = ? AND session_id = ?').run(
          session.agent,
          session.sessionId,
        );
        return binding;
      });
    },
    unbindSession(robotId: string, bindingId?: string) {
      return transaction(() => {
        const binding = getRobotBinding(robotId);
        if (bindingId !== undefined && binding?.id !== bindingId) return false;
        if (binding) windowed.cancel(binding);
        requestCancellations(robotId);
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
        const window =
          db.prepare('SELECT channel_id FROM robots WHERE id=?').get(robotId)?.channel_id ===
          'weixin';
        const saved = window
          ? { ...message, replyTarget: { type: 'direct', id: chatId } }
          : message;
        const inserted = db
          .prepare(
            `
          INSERT INTO deliveries (robot_id, message_id, session_id, agent_id,channel_id,status, message, binding, updated_at)
          VALUES (?,?,?,?,(SELECT channel_id FROM robots WHERE id=?),?,?,?,?) ON CONFLICT (robot_id, message_id) DO NOTHING
        `,
          )
          .run(
            robotId,
            message.messageId,
            binding?.session.sessionId ?? null,
            binding?.session.agent ?? null,
            robotId,
            binding ? 'pending' : 'ignored',
            binding ? JSON.stringify(saved) : null,
            binding ? JSON.stringify(binding) : null,
            receivedAt,
          );
        if (inserted.changes) {
          if (binding) {
            if (window) windowed.activate(message, binding);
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
        db.prepare(`SELECT id, direction, origin, delivery_state AS deliveryState, text, speaker, chat_name AS chatName, occurred_at AS occurredAt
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
        if (row.deliveryState == null) delete row.deliveryState;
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
        db.prepare(
          "UPDATE deliveries SET message=NULL,binding=NULL,result=NULL WHERE status='held' AND updated_at<=?",
        ).run(cutoff);
        db.prepare('DELETE FROM robot_messages WHERE occurred_at <= ?').run(cutoff);
        db.prepare(
          `UPDATE deliveries SET status = 'expired', message = NULL, binding = NULL, checkpoint=NULL,result=NULL, updated_at = ?
          WHERE status IN ('pending','reply_ready','reply_waiting') AND updated_at <= ?`,
        ).run(now, cutoff);
      });
    },
    pendingSessions(): string[] {
      return db
        .prepare(
          `SELECT DISTINCT agent_id,session_id FROM deliveries WHERE status IN (${recoverable}) ORDER BY id`,
        )
        .all()
        .map(row => workerKey({ agent: String(row.agent_id), sessionId: String(row.session_id) }));
    },
    pendingFor(key: string): Delivery | undefined {
      const [agent, id] = JSON.parse(key);
      const row = db
        .prepare(
          `SELECT * FROM deliveries WHERE agent_id=? AND session_id=? AND status IN (${recoverable},'held') AND (status NOT IN ('pending','reply_ready') OR updated_at>?) ORDER BY status!='held',status='pending',id LIMIT 1`,
        )
        .get(agent, id, Date.now() - retentionMs);
      if (!row || row.status === 'held') return;
      const binding = JSON.parse(String(row.binding));
      const message = JSON.parse(String(row.message));
      if (
        workerKey(binding.session) !== key ||
        message.chat.robotId !== row.robot_id ||
        binding.robotId !== row.robot_id ||
        (row.channel_id &&
          db.prepare('SELECT channel_id FROM robots WHERE id=?').get(row.robot_id)?.channel_id !==
            row.channel_id)
      )
        throw new Error('任务身份不匹配');
      return {
        id: Number(row.id),
        ...(row.channel_id === 'weixin' ? { windowed: true } : {}),
        status: String(row.status),
        binding,
        message,
        attemptId: String(row.attempt_id),
        checkpoint: JSON.parse(String(row.checkpoint)),
        result: JSON.parse(String(row.result)),
      };
    },
    beginExecution(id: number, attemptId: string, checkpoint: Payload) {
      return (
        db
          .prepare(
            "UPDATE deliveries SET status='executing',attempt_id=?,checkpoint=?,updated_at=? WHERE id=? AND status='pending'",
          )
          .run(attemptId, JSON.stringify(checkpoint), Date.now(), id).changes === 1
      );
    },
    checkpoint(id: number, attemptId: string, value: Payload) {
      if (
        !db
          .prepare(
            "UPDATE deliveries SET checkpoint=? WHERE id=? AND attempt_id=? AND status IN ('executing','cancelling')",
          )
          .run(JSON.stringify(value), id, attemptId).changes
      )
        throw new Error('过期回执');
    },
    saveResult(id: number, result: Outcome) {
      return transaction(() => {
        const now = Date.now();
        const row = db
          .prepare(
            `UPDATE deliveries SET status='reply_ready',
          result=CASE WHEN channel_id='weixin' THEN ? ELSE ? END,updated_at=?
          WHERE id=? AND status IN ('pending','executing') RETURNING channel_id`,
          )
          .get(
            JSON.stringify({ status: result.status, text: '' }),
            JSON.stringify(result),
            now,
            id,
          );
        if (row?.channel_id === 'weixin') windowed.save(id, result, now);
        return !!row;
      });
    },
    beginReply(id: number) {
      return (
        db
          .prepare(
            "UPDATE deliveries SET status='sending',updated_at=CASE WHEN channel_id='weixin' THEN updated_at ELSE ? END,binding=json_set(binding,'$.bindingId',json_extract(binding,'$.id')) WHERE id=? AND status='reply_ready'",
          )
          .run(Date.now(), id).changes === 1
      );
    },
    requestCancellations,
    finish,
    recoverInterrupted() {
      windowed.recover();
      db.prepare(
        "UPDATE deliveries SET status='uncertain',message=NULL,binding=NULL,result=NULL,checkpoint=NULL,updated_at=? WHERE status='sending'",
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
