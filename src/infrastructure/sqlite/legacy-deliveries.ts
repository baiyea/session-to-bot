import type { SessionBinding } from '../../core/models.js';
import { ROBOT_MESSAGE_RETENTION_MS } from '../../lib/identity.js';

const terminal = new Set(
  'completed failed unsupported busy ignored expired withdrawn uncertain binding_changed not_loaded approval_required session_in_use session_unavailable interrupted reply_failed'.split(
    ' ',
  ),
);
export function convert(
  row: Record<string, unknown>,
  current?: SessionBinding,
): { status: string; agent?: string; sessionId?: string; attemptId?: string; checkpoint?: object } {
  const status = String(row.status);
  if (terminal.has(status)) return { status };
  const b = JSON.parse(String(row.binding));
  const msg = JSON.parse(String(row.message));
  const s = b?.session;
  if (
    !s?.agent ||
    !s.sessionId ||
    !s.cwd ||
    (b.robotId ?? b.chat?.robotId) !== row.robot_id ||
    msg?.chat?.robotId !== row.robot_id ||
    !msg.replyTarget?.id ||
    !['direct', 'group'].includes(msg.replyTarget.type) ||
    typeof msg.text !== 'string' ||
    (row.message_id && msg.messageId !== row.message_id) ||
    (row.session_id !== s.sessionId &&
      !(s.agent === 'claude' && row.session_id === 'claude:' + s.sessionId))
  )
    throw new Error('任务身份不明 ' + row.id);
  const identity = { agent: s.agent as string, sessionId: s.sessionId as string };
  const valid =
    current &&
    b.id === current.id &&
    b.executionRevision === current.executionRevision &&
    b.executionMode === current.executionMode &&
    s.agent === current.session.agent &&
    s.sessionId === current.session.sessionId &&
    s.cwd === current.session.cwd;
  if (status === 'running' || status === 'shared_sending')
    return { ...identity, status: 'uncertain' };
  if (status === 'pending') {
    const known =
      (s.agent === 'codex' && b.executionMode === 'desktop-queue') ||
      (s.agent === 'claude' && b.executionMode === 'claude-resume');
    return {
      ...identity,
      status:
        Number(row.updated_at) <= Date.now() - ROBOT_MESSAGE_RETENTION_MS
          ? 'expired'
          : !known || !b.id || !Number.isSafeInteger(b.executionRevision)
            ? 'held'
            : valid
              ? 'pending'
              : 'binding_changed',
    };
  }
  if (
    !['shared_submitting', 'shared_observing', 'shared_withdrawing'].includes(status) ||
    s.agent !== 'codex' ||
    b.executionMode !== 'desktop-queue' ||
    !b.id
  )
    return { ...identity, status: 'held' };
  const attemptId = row.client_user_message_id;
  if (
    typeof attemptId !== 'string' ||
    !attemptId ||
    !Number.isSafeInteger(row.observe_until) ||
    !row.observe_until
  )
    return { ...identity, status: 'uncertain' };
  return {
    ...identity,
    status: status === 'shared_withdrawing' || !valid ? 'cancelling' : 'executing',
    attemptId,
    checkpoint: {
      version: 1,
      clientUserMessageId: attemptId,
      queueItemId: row.queue_item_id ?? undefined,
      observeUntil: row.observe_until,
    },
  };
}
