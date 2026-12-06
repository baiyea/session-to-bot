import { setTimeout as delay } from 'node:timers/promises';
import type { AgentAdapter } from '../../core/models.js';
import type { AgentPort, Context, Task, Outcome } from '../../core/ports.js';
import type { DesktopQueueAdapter, QueueRef } from './contracts.js';
const messages = {
  not_loaded: '请在 Codex Desktop 打开该会话后重发。',
  busy: '会话仍忙，请稍后重发。',
  failed: 'Codex 处理失败，请在电脑上查看原会话。',
  unsupported: '当前平台或 Codex 版本暂不支持桌面共享。',
  uncertain: '本次结果未知，请在桌面查看。',
  withdrawn: '等待超时，已从桌面队列撤回本条消息。',
};
function outcome(status: keyof typeof messages): Outcome {
  return { status, text: messages[status] };
}
function reference(t: Task): QueueRef {
  const c = t.checkpoint;
  if (
    c?.version !== 1 ||
    !t.attemptId ||
    c.clientUserMessageId !== t.attemptId ||
    !Number.isSafeInteger(c.observeUntil) ||
    (c.queueItemId !== undefined && typeof c.queueItemId !== 'string')
  )
    throw new Error('无效的队列恢复数据');
  return {
    session: t.session,
    clientUserMessageId: t.attemptId,
    queueItemId: c.queueItemId as string | undefined,
  };
}
export function codexPort(agent: AgentAdapter, q?: DesktopQueueAdapter): AgentPort {
  async function cancel(t: Task) {
    return (await q?.withdraw(reference(t), AbortSignal.timeout(15000))) === 'withdrawn';
  }
  async function run(t: Task, ctx: Context, first: boolean): Promise<Outcome> {
    if (!q) return outcome(first ? 'unsupported' : 'uncertain');
    const ref = reference(t);
    const { signal, isCurrent } = ctx;
    const wait = () => delay(700, undefined, { signal }).catch(() => {});
    function record(id: string) {
      ref.queueItemId = id;
      ctx.saveCheckpoint({ ...t.checkpoint, queueItemId: id });
    }
    if (first) {
      const deadline = Date.now() + 30000;
      while (isCurrent()) {
        const r = await q.check(t.session, signal).catch(() => 'unsupported' as const);
        if (r === 'busy' && Date.now() < deadline) {
          await wait();
          continue;
        }
        if (r !== 'ready') return outcome(r);
        break;
      }
      if (!isCurrent() || Date.now() >= deadline) return outcome('busy');
      const result = await q
        .submit(ref, t.text, () => isCurrent() && Date.now() < deadline, signal)
        .catch(() => ({ kind: 'uncertain' as const }));
      if (result.kind === 'rejected') return outcome('failed');
      if (result.kind === 'blocked')
        return outcome(
          ['ready', 'revoked'].includes(result.readiness)
            ? 'busy'
            : (result.readiness as 'busy' | 'unsupported' | 'not_loaded'),
        );
      if (result.kind === 'accepted') record(result.queueItemId);
    }
    while (!signal.aborted && isCurrent() && Date.now() < Number(t.checkpoint.observeUntil)) {
      const seen = await q.observe(ref, signal).catch(() => ({ kind: 'unresolved' as const }));
      if (seen.kind === 'queued' && !ref.queueItemId) record(seen.queueItemId);
      if (seen.kind === 'completed' || seen.kind === 'failed') {
        const r = await q.check(t.session, signal, seen.turnId).catch(() => 'unsupported');
        if (r !== 'ready' && r !== 'busy') return outcome('uncertain');
        return seen.kind === 'completed'
          ? { status: 'completed', text: seen.text }
          : outcome('failed');
      }
      if (isCurrent()) await wait();
    }
    if (!isCurrent()) return outcome('uncertain');
    return outcome((await cancel(t)) ? 'withdrawn' : 'uncertain');
  }
  return {
    id: 'codex',
    name: 'Codex',
    mode: 'desktop-queue',
    listSessions: options => agent.listSessions(options),
    inspect: (s, signal) => q?.check(s, signal) ?? Promise.resolve('unsupported'),
    prepare: id => ({
      version: 1,
      clientUserMessageId: id,
      observeUntil: Date.now() + 30 * 60_000,
    }),
    start: (t, c) => run(t, c, true),
    recover: (t, c) => run(t, c, false),
    cancel,
  };
}
