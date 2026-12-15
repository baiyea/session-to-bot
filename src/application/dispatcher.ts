import { randomUUID } from 'node:crypto';
import type { InboundMessage, MessageSent, ReplyTarget } from '../core/models.js';
import type {
  AgentPort,
  Delivery,
  DeliveryRepository,
  Task,
  Outcome,
  Context,
} from '../core/ports.js';
type BridgeOptions = {
  store: DeliveryRepository;
  agents: ReadonlyMap<string, AgentPort>;
  canDeliver?(robotId: string): boolean;
  sendText(
    robotId: string,
    target: ReplyTarget,
    text: string,
    isCurrent: () => boolean,
    onSent: MessageSent,
  ): Promise<boolean | void>;
};

const unknown: Outcome = {
  status: 'uncertain',
  text: '执行结果未知，请先检查原会话，避免重复执行。',
};
export function createDispatcher({
  store,
  agents,
  sendText,
  canDeliver = () => true,
}: BridgeOptions) {
  const workers = new Map<string, Promise<void>>();
  const running = new Map<Delivery, AbortController>();
  let active: AbortController | undefined;
  let paused = false;
  async function sendWindowed(job: Delivery, canSend: () => boolean) {
    const parts = store.windowed;
    try {
      while (canSend()) {
        const part = parts.claim(job);
        if (!part) break;
        let submitted = false;
        let permitted: boolean | undefined;
        const preflight = () => {
          const ready = canSend() && Date.now() < part.deadline;
          permitted ||= ready;
          return ready;
        };
        try {
          const sent = await sendText(
            job.binding.robotId,
            part.target,
            part.text,
            preflight,
            () => {
              parts.submitted(part.id);
              submitted = true;
            },
          );
          if (!submitted) {
            if (sent === false && permitted === false) parts.skipped(part.id);
            break;
          }
        } catch {
          // A request may have reached the platform. Never replay the claimed part.
          break;
        }
      }
    } finally {
      parts.settle(job.id);
    }
  }
  async function runDelivery(job: Delivery, signal: AbortSignal) {
    const { binding, message, id } = job;
    const current = () => !signal.aborted && store.isCurrentBinding(binding);
    const canSend = () => current() && canDeliver(binding.robotId);
    const port = agents.get(binding.session.agent);
    if (!port || port.mode !== binding.executionMode) {
      store.finish(id, 'held');
      return;
    }
    if (job.status === 'reply_ready') {
      if (!current()) {
        store.finish(id, 'binding_changed');
        return;
      }
      if (!canSend() || !store.beginReply(id)) return;
      if (job.windowed) return sendWindowed(job, canSend);
      const { status, text } = job.result;
      try {
        const sent = await sendText(
          binding.robotId,
          message.replyTarget,
          text,
          canSend,
          (part, fragment, at) =>
            store.recordSent(id, part, fragment, at, status === 'completed' ? 'agent' : 'system'),
        );
        store.finish(id, sent === false ? 'uncertain' : current() ? status : 'binding_changed');
      } catch {
        store.finish(id, 'uncertain');
      }
      return;
    }
    const first = job.status === 'pending';
    if (first && !current()) {
      store.finish(id, 'binding_changed');
      return;
    }
    const attemptId = first ? randomUUID() : job.attemptId;
    const task: Task = {
      attemptId,
      session: binding.session,
      text: message.text,
      checkpoint: first ? port.prepare(attemptId) : job.checkpoint,
    };
    if (first && !store.beginExecution(id, attemptId, task.checkpoint)) return;
    const cancel = async () => {
      const confirmed = await port.cancel?.(task).catch(() => false);
      store.finish(id, confirmed ? 'withdrawn' : 'uncertain');
    };
    if (job.status === 'cancelling' || !current()) return cancel();
    const abort = new AbortController();
    running.set(job, abort);
    const ctx: Context = {
      signal: AbortSignal.any([signal, abort.signal]),
      isCurrent: current,
      saveCheckpoint(value) {
        store.checkpoint(id, attemptId, value);
        task.checkpoint = value;
      },
    };
    let result: Outcome;
    try {
      result = first ? await port.start(task, ctx) : ((await port.recover?.(task, ctx)) ?? unknown);
    } catch {
      result = unknown;
    } finally {
      running.delete(job);
    }
    if (!current() || !store.saveResult(id, result)) await cancel();
  }

  async function drain(sessionId: string, signal: AbortSignal) {
    while (!signal.aborted && !paused) {
      const job = store.pendingFor(sessionId);
      if (!job) return;
      if (
        ['pending', 'reply_ready'].includes(job.status) &&
        store.isCurrentBinding(job.binding) &&
        !canDeliver(job.message.chat.robotId)
      )
        return;
      await runDelivery(job, signal);
    }
  }

  function wake() {
    for (const [job, abort] of running) if (!store.isCurrentBinding(job.binding)) abort.abort();
    if (!active || paused) return;
    const { signal } = active;
    for (const sessionId of store.pendingSessions()) {
      if (workers.has(sessionId)) continue;
      const next = store.pendingFor(sessionId);
      if (
        !next ||
        (['pending', 'reply_ready'].includes(next.status) &&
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

  function resume() {
    paused = false;
    wake();
  }

  async function withdrawRevoked() {
    const signal = AbortSignal.abort();
    await Promise.allSettled(
      store.pendingSessions().map(async sessionId => {
        if (workers.has(sessionId)) return;
        for (
          let job = store.pendingFor(sessionId);
          job?.status === 'cancelling';
          job = store.pendingFor(sessionId)
        ) {
          await runDelivery(job, signal);
        }
      }),
    );
  }

  return {
    async accept(message: InboundMessage) {
      if (paused) throw new Error('后台正在暂停');
      store.accept(message);
      wake();
    },
    async quiesce() {
      paused = true;
      const results = await Promise.allSettled(workers.values());
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    },
    resume,
    start() {
      active ??= new AbortController();
      wake();
    },
    async stop() {
      active?.abort();
      active = undefined;
      store.requestCancellations();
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
