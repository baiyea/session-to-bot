import { setTimeout as delay } from 'node:timers/promises';
import type { AgentResult } from '../../core/ports.js';
import type { DesktopQueueAdapter, QueueRef } from './contracts.js';
const messages = {
  not_loaded: '请在 Codex Desktop 打开该会话后重发。',
  busy: '会话仍忙，请稍后重发。',
  failed: 'Codex 处理失败，请在电脑上查看原会话。',
  connection_failed: 'Codex 执行失败，无法连接服务。请在 Codex Desktop 查看原会话。',
  interrupted: 'Codex 本次执行已中断。请在 Codex Desktop 查看原会话。',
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
  onProgress?: (text: string) => void,
): Promise<AgentResult> {
  const signal = AbortSignal.timeout(30 * 60_000);
  const wait = (ms = 700) => delay(ms, undefined, { signal }).catch(() => {});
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
  let checkAt = onProgress && result.kind === 'accepted' ? performance.now() + 10_000 : undefined;
  let checked = false;
  while (!signal.aborted) {
    const checkingProgress = !checked && checkAt !== undefined && performance.now() >= checkAt;
    const seen = await q
      .observe(ref, signal, checkingProgress)
      .catch(() => ({ kind: 'unresolved' as const }));
    if (signal.aborted) break;
    if (seen.kind === 'queued' && !ref.queueItemId) ref.queueItemId = seen.queueItemId;
    if (
      seen.kind === 'completed' ||
      (seen.kind === 'failed' && (!onProgress || seen.ended)) ||
      (seen.kind === 'interrupted' && onProgress)
    ) {
      const r = await q.check(ref.session, signal, seen.turnId).catch(() => 'unsupported');
      if (r !== 'ready' && r !== 'busy') {
        if (!onProgress) return outcome('uncertain');
        checked = true;
        await wait();
        continue;
      }
      if (seen.kind === 'completed') return { success: true, text: seen.text };
      if (seen.kind === 'interrupted') return outcome('interrupted');
      return outcome(onProgress && seen.connectionFailed ? 'connection_failed' : 'failed');
    }
    // A lost submission response starts the clock only when the exact receipt can be recovered.
    if (
      onProgress &&
      checkAt === undefined &&
      (seen.kind === 'queued' || seen.kind === 'incomplete')
    )
      checkAt = performance.now() + 10_000;
    if (seen.kind === 'finished') checked = true;
    if (checkingProgress && !checked) {
      checked = true;
      if (seen.kind !== 'failed') {
        const summary = seen.kind === 'incomplete' && seen.summary;
        onProgress?.(
          summary
            ? 'Codex 最新进度 · ' + summary
            : 'Codex 已接收消息，暂未检测到执行进展，正在继续监测。',
        );
      }
    }
    const remaining = !checked && checkAt !== undefined ? checkAt - performance.now() : 700;
    if (remaining > 0) await wait(Math.min(700, remaining));
  }
  return outcome('uncertain');
}
