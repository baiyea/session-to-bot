import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { BindingConflictError } from '../../lib/identity.js';
import type { LegacyChatBinding, SessionBinding, SessionRef } from '../../core/models.js';
import type { CredentialStore } from './credentials.js';
import { convert } from './legacy-deliveries.js';

export function migrateV1(
  db: DatabaseSync,
  vault: CredentialStore,
  saveSessionBinding: (id: string, session: SessionRef, mode: string) => SessionBinding,
  getRobotBinding: (id: string) => SessionBinding | undefined,
) {
  const version = db.prepare('PRAGMA user_version').get()!.user_version;
  if (version === 1) return;
  if (version !== 0) throw new Error('不支持的数据库版本');
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all();
  if (
    tables.length &&
    !tables.some(t =>
      ['bindings', 'session_bindings', 'pending_registrations'].includes(String(t.name)),
    )
  )
    throw new Error('无法识别旧数据库');
  function listLegacyChatBindings(): LegacyChatBinding[] {
    return db
      .prepare('SELECT payload FROM bindings ORDER BY robot_id, chat_id')
      .all()
      .map(row => JSON.parse(String(row.payload)));
  }

  const migrated = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'session_bindings'").get();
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
    -- Older installations insert three positional values into pending_registrations.
    CREATE TABLE IF NOT EXISTS registration_directories (
      id TEXT PRIMARY KEY REFERENCES pending_registrations(id) ON DELETE CASCADE, cwd TEXT NOT NULL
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
      "ALTER TABLE session_bindings ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'desktop-queue'",
    );
  if (!bindingFields.has('execution_revision'))
    db.exec(
      'ALTER TABLE session_bindings ADD COLUMN execution_revision INTEGER NOT NULL DEFAULT 0',
    );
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
        if (binding.session.agent !== 'codex') throw new BindingConflictError('历史绑定类型未知');
        // Per-chat sender restrictions cannot be safely promoted to robot-wide access.
        saveSessionBinding(binding.chat.robotId, binding.session, 'legacy-review');
      } catch (error) {
        if (!(error instanceof BindingConflictError)) throw error;
        conflicts.add(error.message);
      }
    }
    if (conflicts.size) throw new BindingConflictError([...conflicts].join('\n'));
  }

  db.exec(`
 CREATE TABLE robots_v1(id TEXT PRIMARY KEY,name TEXT NOT NULL,account TEXT NOT NULL,channel_id TEXT NOT NULL,UNIQUE(channel_id,account));
 INSERT INTO robots_v1 SELECT id,name,account,'dingtalk' FROM robots;
 DROP TABLE robots;
 ALTER TABLE robots_v1 RENAME TO robots;
 CREATE TABLE session_bindings_v1(id TEXT PRIMARY KEY,robot_id TEXT NOT NULL UNIQUE,agent TEXT NOT NULL,session_id TEXT NOT NULL,cwd TEXT NOT NULL,chat_managed INTEGER NOT NULL,execution_mode TEXT NOT NULL,execution_revision INTEGER NOT NULL DEFAULT 0,UNIQUE(agent,session_id));
 INSERT INTO session_bindings_v1 SELECT id,robot_id,agent,session_id,cwd,chat_managed,CASE WHEN agent='codex' AND execution_mode='direct' THEN 'desktop-queue' ELSE execution_mode END,execution_revision FROM session_bindings;
 DROP TABLE session_bindings;
 ALTER TABLE session_bindings_v1 RENAME TO session_bindings;
 ALTER TABLE pending_registrations ADD COLUMN channel_id TEXT NOT NULL DEFAULT 'dingtalk';
 ALTER TABLE pending_registrations ADD COLUMN new_only INTEGER NOT NULL DEFAULT 0;
 ALTER TABLE deliveries ADD COLUMN agent_id TEXT;
 ALTER TABLE deliveries ADD COLUMN channel_id TEXT;
 ALTER TABLE deliveries ADD COLUMN attempt_id TEXT;
 ALTER TABLE deliveries ADD COLUMN checkpoint TEXT;
 ALTER TABLE deliveries ADD COLUMN result TEXT;
 ALTER TABLE deliveries ADD COLUMN legacy_status TEXT;
 UPDATE deliveries SET channel_id='dingtalk',legacy_status=status;
 CREATE UNIQUE INDEX unique_attempt ON deliveries(attempt_id);
 CREATE INDEX delivery_worker ON deliveries(agent_id,session_id,status,id);
 `);
  for (const row of db
    .prepare(
      'SELECT c.robot_id,r.account FROM robot_credentials c LEFT JOIN robots r ON c.robot_id=r.id',
    )
    .all()) {
    const value = vault.read(String(row.robot_id));
    if (
      !value ||
      typeof value.appKey !== 'string' ||
      !value.appSecret ||
      (row.account && createHash('sha256').update(value.appKey).digest('hex') !== row.account)
    )
      throw new Error('凭据身份不匹配');
  }
  for (const row of db.prepare('SELECT * FROM deliveries').all()) {
    const next = convert(row, getRobotBinding(String(row.robot_id)));
    db.prepare(
      'UPDATE deliveries SET status=?,agent_id=?,session_id=?,attempt_id=?,checkpoint=? WHERE id=?',
    ).run(
      next.status,
      next.agent ?? null,
      next.sessionId ?? row.session_id,
      next.attemptId ?? null,
      next.checkpoint ? JSON.stringify(next.checkpoint) : null,
      row.id,
    );
  }
  db.exec(
    "UPDATE deliveries SET message=NULL,binding=NULL WHERE status NOT IN ('executing','cancelling','pending','held')",
  );
  if (
    db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
    db.prepare('PRAGMA foreign_key_check').get()
  )
    throw new Error('迁移校验失败');
  db.exec('PRAGMA user_version=1');
}
