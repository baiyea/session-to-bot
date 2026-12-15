import { setTimeout as delay } from 'node:timers/promises';
import type { AgentResult } from '../../core/ports.js';
import type { DesktopQueueAdapter, QueueRef } from './contracts.js';
const messages = {
  not_loaded: '请在 Codex Desktop 打开该会话后重发。',
  busy: '会话仍忙，请稍后重发。',
  failed: 'Codex 处理失败，请在电脑上查看原会话。',
  unsupported: '当前平台或 Codex 版本暂不支持桌面共享。',
  uncertain: '本次结果未知，请在桌面查看。',
};
function outcome(code: keyof typeof messages): AgentResult {
  return { success: false, code, message: messages[code] };
}
export async function execute(
  q: DesktopQueueAdapter,
  ref: QueueRef,
  text: string,
): Promise<AgentResult> {
  const signal = AbortSignal.timeout(30 * 60_000);
  const wait = () => delay(700, undefined, { signal }).catch(() => {});
  const deadline = Date.now() + 30000;
  while (!signal.aborted) {
    const r = await q.check(ref.session, signal).catch(() => 'unsupported' as const);
    if (r === 'busy' && Date.now() < deadline) {
      await wait();
      continue;
    }
    if (r !== 'ready') return outcome(r);
    break;
  }
  if (Date.now() >= deadline) return outcome('busy');
  const result = await q
    .submit(ref, text, () => Date.now() < deadline, signal)
    .catch(() => ({ kind: 'uncertain' as const }));
  if (result.kind === 'rejected') return outcome('failed');
  if (result.kind === 'blocked')
    return outcome(
      ['ready', 'revoked'].includes(result.readiness)
        ? 'busy'
        : (result.readiness as 'busy' | 'unsupported' | 'not_loaded'),
    );
  if (result.kind === 'accepted') ref.queueItemId = result.queueItemId;
  while (!signal.aborted) {
    const seen = await q.observe(ref, signal).catch(() => ({ kind: 'unresolved' as const }));
    if (seen.kind === 'queued' && !ref.queueItemId) ref.queueItemId = seen.queueItemId;
    if (seen.kind === 'completed' || seen.kind === 'failed') {
      const r = await q.check(ref.session, signal, seen.turnId).catch(() => 'unsupported');
      if (r !== 'ready' && r !== 'busy') return outcome('uncertain');
      return seen.kind === 'completed' ? { success: true, text: seen.text } : outcome('failed');
    }
    await wait();
  }
  return outcome('uncertain');
}
