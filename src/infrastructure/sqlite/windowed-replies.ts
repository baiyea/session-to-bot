import type { DatabaseSync } from 'node:sqlite';
import type { InboundMessage, SessionBinding } from '../../core/models.js';
import type { Delivery, Outcome } from '../../core/ports.js';
import { fragments } from '../../lib/fragments.js';
import { ROBOT_MESSAGE_RETENTION_MS as retention } from '../../lib/identity.js';
import type { CredentialStore } from './credentials.js';

const day = 24 * 60 * 60_000;
const contextKey = (id: string) => 'reply-context:' + id;

export function windowedReplies(
  db: DatabaseSync,
  vault: CredentialStore,
  transaction: <T>(action: () => T) => T,
  current: (binding: SessionBinding) => boolean,
  finish: (id: number, status: string) => void,
) {
  function settle(id: number) {
    transaction(() => {
      const row = db
        .prepare("SELECT binding,result FROM deliveries WHERE id=? AND status='sending'")
        .get(id);
      if (!row) return;
      const valid = current(JSON.parse(String(row.binding)));
      const pending = db
        .prepare(
          `UPDATE robot_messages SET delivery_state=?
        WHERE delivery_id=? AND delivery_state IN ('pending','waiting') AND occurred_at>?`,
        )
        .run(valid ? 'waiting' : 'cancelled', id, Date.now() - retention).changes;
      if (!valid) return finish(id, 'binding_changed');
      if (pending) {
        db.prepare("UPDATE deliveries SET status='reply_waiting' WHERE id=?").run(id);
        return;
      }
      const states = db
        .prepare(
          `SELECT count(*) AS total, sum(delivery_state!='submitted') AS unknown
        FROM robot_messages WHERE delivery_id=? AND direction='out' AND occurred_at>?`,
        )
        .get(id, Date.now() - retention)!;
      finish(
        id,
        !states.total
          ? 'expired'
          : states.unknown
            ? 'uncertain'
            : JSON.parse(String(row.result)).status,
      );
    });
  }
  return {
    // Called only for new deliveries, inside the same transaction as deduplication.
    activate(message: InboundMessage, binding: SessionBinding) {
      const { robotId, chatId } = message.chat;
      const { type, id, receivedAt, contextToken } = message.replyTarget;
      if (
        type !== 'direct' ||
        id !== chatId ||
        message.senderId !== id ||
        vault.read(robotId)?.userId !== id ||
        typeof receivedAt !== 'number' ||
        !Number.isSafeInteger(receivedAt) ||
        receivedAt <= 0 ||
        typeof contextToken !== 'string' ||
        !contextToken.trim()
      )
        throw new Error('回复身份或凭据无效');
      const now = Date.now();
      const at = Math.min(receivedAt, now);
      const key = contextKey(binding.id);
      if (at <= now - day || at < Number(vault.read(key)?.receivedAt ?? 0)) return;
      vault.write(key, { robotId, id, receivedAt: at, contextToken });
      db.prepare(
        `UPDATE deliveries SET status='reply_ready'
        WHERE robot_id=? AND status='reply_waiting' AND updated_at>?
        AND json_extract(binding,'$.id')=? AND json_extract(message,'$.chat.chatId')=?`,
      ).run(robotId, now - retention, binding.id, id);
    },
    save(id: number, result: Outcome, now: number) {
      const insert = db.prepare(`INSERT INTO robot_messages
        (binding_id,delivery_id,direction,part,text,speaker,chat_name,occurred_at,origin,delivery_state)
        SELECT json_extract(d.binding,'$.id'),d.id,'out',?,?,r.name,json_extract(d.message,'$.chatName'),?,?,'pending'
        FROM deliveries d JOIN robots r ON r.id=d.robot_id WHERE d.id=?`);
      let part = 0;
      for (const text of fragments(result.text)) {
        insert.run(part++, text, now, result.status === 'completed' ? 'agent' : 'system', id);
      }
    },
    // Persist the uncertainty before issuing HTTP. A crash can never replay this part.
    claim(job: Delivery) {
      const { binding, message } = job;
      const context = vault.read(contextKey(binding.id));
      if (
        !context ||
        !current(binding) ||
        context.robotId !== binding.robotId ||
        context.id !== message.senderId ||
        context.id !== message.chat.chatId ||
        context.id !== message.replyTarget.id ||
        context.id !== vault.read(binding.robotId)?.userId
      )
        return;
      const deadline = Number(context.receivedAt) + day;
      if (Date.now() >= deadline) return;
      const row = db
        .prepare(
          `UPDATE robot_messages SET delivery_state='unknown'
        WHERE id=(SELECT id FROM robot_messages WHERE delivery_id=? AND binding_id=?
        AND delivery_state IN ('pending','waiting') AND occurred_at>? ORDER BY part LIMIT 1)
        AND EXISTS (SELECT 1 FROM deliveries WHERE id=? AND status='sending')
        RETURNING id,text`,
        )
        .get(job.id, binding.id, Date.now() - retention, job.id);
      if (row)
        return {
          id: Number(row.id),
          text: String(row.text),
          deadline,
          target: {
            type: 'direct' as const,
            id: message.senderId,
            contextToken: context.contextToken,
            receivedAt: context.receivedAt,
          },
        };
    },
    submitted(id: number) {
      db.prepare(
        "UPDATE robot_messages SET delivery_state='submitted' WHERE id=? AND delivery_state='unknown'",
      ).run(id);
    },
    skipped(id: number) {
      db.prepare(
        "UPDATE robot_messages SET delivery_state='waiting' WHERE id=? AND delivery_state='unknown'",
      ).run(id);
    },
    settle,
    recover() {
      for (const row of db
        .prepare("SELECT id FROM deliveries WHERE channel_id='weixin' AND status='sending'")
        .all())
        settle(Number(row.id));
    },
    cancel(binding: SessionBinding) {
      db.prepare('DELETE FROM robot_credentials WHERE robot_id=?').run(contextKey(binding.id));
      db.prepare(
        `UPDATE robot_messages SET delivery_state='cancelled'
        WHERE binding_id=? AND delivery_state IN ('pending','waiting')`,
      ).run(binding.id);
      for (const row of db
        .prepare(
          `SELECT id FROM deliveries WHERE robot_id=? AND channel_id='weixin'
        AND status IN ('reply_ready','reply_waiting')`,
        )
        .all(binding.robotId))
        finish(Number(row.id), 'binding_changed');
    },
  };
}
