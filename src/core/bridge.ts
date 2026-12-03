import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  DesktopQueueAdapter,
  InboundMessage,
  MessageSent,
  QueueRef,
  ReplyTarget,
} from './contracts.js';
import type { BridgeStore, Delivery } from './store.js';

type BridgeOptions = {
  store: BridgeStore;
  desktopQueue?: DesktopQueueAdapter;
  canDeliver?(robotId: string): boolean;
  sendText(
    robotId: string,
    target: ReplyTarget,
    text: string,
    isCurrent: () => boolean,
    onSent: MessageSent,
  ): Promise<boolean | void>;
};

const sharedFailure = {
  not_loaded: '请在 Codex Desktop 打开该会话后重发。',
  busy: '会话仍忙，请稍后重发。',
  failed: 'Codex 处理失败，请在电脑上查看原会话。',
  unsupported: '当前平台或 Codex 版本暂不支持桌面共享。',
  uncertain: '本次结果未知，请在桌面查看。',
  withdrawn: '等待超时，已从桌面队列撤回本条消息。',
};

export function createBridge({
  store,
  desktopQueue,
  sendText,
  canDeliver = () => true,
}: BridgeOptions) {
  const workers = new Map<string, Promise<void>>();
  let active: AbortController | undefined;

  async function runShared(job: Delivery, signal: AbortSignal) {
    const { id, binding, message } = job;
    const current = () => !signal.aborted && store.isCurrentBinding(binding);
    const online = () => canDeliver(message.chat.robotId);
    const readyToReply = () => current() && online();
    const wait = () => delay(700, undefined, { signal }).catch(() => {});

    async function reply(status: string, text: string, fromWithdrawal = false) {
      if (!readyToReply() || !store.beginSharedReply(id, fromWithdrawal)) {
        store.finish(id, current() ? status : 'binding_changed');
        return;
      }
      try {
        const sent = await sendText(
          message.chat.robotId,
          message.replyTarget,
          text,
          readyToReply,
          (part, fragment, at) =>
            store.recordSent(id, part, fragment, at, status === 'completed' ? 'agent' : 'system'),
        );
        store.finish(id, sent === false ? 'uncertain' : current() ? status : 'binding_changed');
      } catch {
        store.finish(id, 'uncertain');
      }
    }

    if (!desktopQueue) {
      await reply('unsupported', sharedFailure.unsupported);
      return;
    }
    const queue = desktopQueue;
    let ref: QueueRef;
    let observesUntil: number;
    if (job.status === 'pending') {
      if (!current()) {
        store.finish(id, 'binding_changed');
        return;
      }
      const deadline = Date.now() + 30_000;
      let readiness = await queue
        .check(binding.session, signal)
        .catch(() => 'unsupported' as const);
      while (readiness === 'busy' && current() && online() && Date.now() < deadline) {
        await wait();
        if (current() && online() && Date.now() < deadline) {
          readiness = await queue
            .check(binding.session, signal)
            .catch(() => 'unsupported' as const);
        }
      }
      if (!current()) {
        store.finish(id, 'binding_changed');
        return;
      }
      if (!online()) return;
      if (Date.now() >= deadline) {
        await reply('busy', sharedFailure.busy);
        return;
      }
      if (readiness !== 'ready') {
        await reply(readiness, sharedFailure[readiness]);
        return;
      }
      ref = { session: binding.session, clientUserMessageId: randomUUID() };
      observesUntil = Date.now() + 30 * 60_000;
      if (!store.beginSharedSubmission(id, ref.clientUserMessageId, observesUntil)) return;
      const result = await queue
        .submit(ref, message.text, () => readyToReply() && Date.now() < deadline, signal)
        .catch(() => ({ kind: 'uncertain' as const }));
      if (result.kind === 'blocked') {
        const reason = result.readiness;
        if (reason === 'revoked' && readyToReply() && Date.now() >= deadline)
          await reply('busy', sharedFailure.busy);
        else if (reason === 'revoked' || reason === 'ready') store.finish(id, 'binding_changed');
        else await reply(reason, sharedFailure[reason]);
        return;
      }
      if (result.kind === 'rejected') {
        await reply('failed', sharedFailure.failed);
        return;
      }
      if (result.kind === 'accepted') {
        ref.queueItemId = result.queueItemId;
        store.recordQueueReceipt(id, result.queueItemId);
      }
    } else {
      if (!job.clientUserMessageId || !job.observeUntil) {
        store.finish(id, 'uncertain');
        return;
      }
      ref = {
        session: binding.session,
        clientUserMessageId: job.clientUserMessageId,
        queueItemId: job.queueItemId ?? undefined,
      };
      observesUntil = job.observeUntil;
    }

    while (job.status !== 'shared_withdrawing' && current() && Date.now() < observesUntil) {
      const seen = await queue.observe(ref, signal).catch(() => ({ kind: 'unresolved' as const }));
      if (seen.kind === 'queued' && !ref.queueItemId) {
        ref.queueItemId = seen.queueItemId;
        store.recordQueueReceipt(id, seen.queueItemId);
      }
      if (readyToReply() && (seen.kind === 'completed' || seen.kind === 'failed')) {
        const verified = await queue
          .check(binding.session, signal, seen.turnId)
          .catch(() => 'unsupported' as const);
        if (verified !== 'ready' && verified !== 'busy') {
          await reply('uncertain', sharedFailure.uncertain);
          return;
        }
        await reply(seen.kind, seen.kind === 'completed' ? seen.text : sharedFailure.failed);
        return;
      }
      if (current()) await wait();
    }

    store.requestQueueWithdrawal(id);
    const withdrawal = await queue
      .withdraw(ref, AbortSignal.timeout(15_000))
      .catch(() => 'unconfirmed');
    const status = withdrawal === 'withdrawn' ? 'withdrawn' : 'uncertain';
    if (job.status !== 'shared_withdrawing' && readyToReply())
      await reply(status, sharedFailure[status], true);
    else store.finish(id, status);
  }

  async function drain(sessionId: string, signal: AbortSignal) {
    while (!signal.aborted) {
      const job = store.pendingFor(sessionId);
      if (!job) return;
      if (
        job.status === 'pending' &&
        store.isCurrentBinding(job.binding) &&
        !canDeliver(job.message.chat.robotId)
      )
        return;
      await runShared(job, signal);
    }
  }

  function wake() {
    if (!active) return;
    const { signal } = active;
    for (const sessionId of store.pendingSessions()) {
      if (workers.has(sessionId)) continue;
      const next = store.pendingFor(sessionId);
      if (
        !next ||
        (next.status === 'pending' &&
          !canDeliver(next.message.chat.robotId) &&
          store.isCurrentBinding(next.binding))
      )
        continue;
      const work = Promise.resolve()
        .then(() => drain(sessionId, signal))
        .finally(() => workers.delete(sessionId));
      workers.set(sessionId, work);
      // A storage failure is visible as an interrupted delivery on recovery.
      void work.then(wake).catch(() => {
        console.error('消息队列存储失败');
      });
    }
  }

  async function withdrawRevoked() {
    const signal = AbortSignal.abort();
    await Promise.allSettled(
      store.pendingSessions().map(async sessionId => {
        if (workers.has(sessionId)) return;
        for (
          let job = store.pendingFor(sessionId);
          job?.status === 'shared_withdrawing';
          job = store.pendingFor(sessionId)
        ) {
          await runShared(job, signal);
        }
      }),
    );
  }

  return {
    async accept(message: InboundMessage) {
      store.accept(message);
      wake();
    },
    start() {
      active ??= new AbortController();
      wake();
    },
    async stop() {
      active?.abort();
      active = undefined;
      store.requestSharedWithdrawals();
      await Promise.allSettled(workers.values());
      await withdrawRevoked();
    },
    wake,
    withdrawRevoked,
    isBusy(sessionId: string) {
      return workers.has(sessionId);
    },
    async idle() {
      while (workers.size) await Promise.all(workers.values());
    },
  };
}
