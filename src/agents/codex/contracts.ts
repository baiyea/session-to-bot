import type { SessionRef } from '../../core/models.js';
export type DesktopQueueReadiness = 'ready' | 'busy' | 'not_loaded' | 'unsupported';
export type QueueRef = { session: SessionRef; clientUserMessageId: string; queueItemId?: string };
export type QueueSubmission =
  | { kind: 'accepted'; queueItemId: string }
  | { kind: 'rejected' | 'uncertain' }
  | { kind: 'blocked'; readiness: DesktopQueueReadiness | 'revoked' };
export type QueueObservation =
  | { kind: 'queued'; queueItemId: string }
  | { kind: 'running' | 'failed'; turnId: string }
  | { kind: 'completed'; turnId: string; text: string }
  | { kind: 'unresolved' };
export interface DesktopQueueAdapter {
  check(session: SessionRef, signal: AbortSignal, turnId?: string): Promise<DesktopQueueReadiness>;
  submit(
    ref: QueueRef,
    text: string,
    maySubmit: () => boolean,
    signal: AbortSignal,
  ): Promise<QueueSubmission>;
  observe(ref: QueueRef, signal: AbortSignal): Promise<QueueObservation>;
  withdraw(ref: QueueRef, signal: AbortSignal): Promise<'withdrawn' | 'unconfirmed'>;
}
