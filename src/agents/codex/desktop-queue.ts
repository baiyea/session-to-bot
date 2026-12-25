import type {
  DesktopQueueAdapter,
  QueueObservation,
  QueueRef,
  QueueSubmission,
} from './contracts.js';
import type { SessionRef } from '../../core/models.js';
import { CodexRpcResponseError, openAppServer, type Rpc } from './app-server.js';
import { desktopWriter } from './desktop-readiness.js';
import { initializeCodex } from './agent.js';
import { summarizeProgress } from './progress.js';

type Item = { type: string; clientId?: string; phase?: string; text?: string };
type Turn = {
  id: string;
  status: string;
  items: Item[];
  startedAt?: number | null;
  completedAt?: number | null;
  error?: { codexErrorInfo?: unknown } | null;
};
type QueueItem = { id: string; clientUserMessageId: string };
type Page<T> = { data: T[]; nextCursor: string | null };

export function createDesktopQueue(
  resolve = desktopWriter,
  createRpc = openAppServer,
): DesktopQueueAdapter {
  async function current(session: SessionRef | undefined, signal: AbortSignal) {
    const writer = await resolve(session, signal);
    if (typeof writer === 'string') return writer;
    return queue(
      writer.executable,
      async () => {
        const next = await resolve(session, signal);
        if (typeof next === 'string') return next;
        return next.identity === writer.identity && next.executable === writer.executable
          ? 'ready'
          : 'not_loaded';
      },
      createRpc,
    );
  }
  return {
    async check(session, signal, turnId) {
      const adapter = await current(session, signal);
      return typeof adapter === 'string' ? adapter : adapter.check(session, signal, turnId);
    },
    async submit(ref, text, maySubmit, signal) {
      const adapter = await current(ref.session, signal);
      return typeof adapter === 'string'
        ? { kind: 'blocked', readiness: adapter }
        : adapter.submit(ref, text, maySubmit, signal);
    },
    async observe(ref, signal, includeProgress) {
      const adapter = await current(ref.session, signal);
      return typeof adapter === 'string'
        ? { kind: 'unresolved' }
        : adapter.observe(ref, signal, includeProgress);
    },
    async withdraw(ref, signal) {
      let adapter = await current(ref.session, signal);
      // Withdrawal never executes a turn. The exact client and queue IDs still have to match.
      if (adapter === 'not_loaded') adapter = await current(undefined, signal);
      return typeof adapter === 'string' ? 'unconfirmed' : adapter.withdraw(ref, signal);
    },
  };
}

function queue(
  executable: string,
  checkOwner: DesktopQueueAdapter['check'],
  createRpc: typeof openAppServer,
): DesktopQueueAdapter {
  async function useRpc<T>(signal: AbortSignal, run: (rpc: Rpc) => Promise<T>) {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    bounded.throwIfAborted();
    const rpc = createRpc(executable);
    const close = () => rpc.close();
    bounded.addEventListener('abort', close, { once: true });
    try {
      await initializeCodex(rpc, true);
      return await run(rpc);
    } finally {
      bounded.removeEventListener('abort', close);
      if (!bounded.aborted) close();
    }
  }

  async function find<T>(
    rpc: Rpc,
    method: string,
    params: Record<string, unknown>,
    matches: (row: T) => boolean,
  ) {
    let cursor: string | null = null;
    const cursors = new Set<string>();
    do {
      const page = (await rpc.request(method, { ...params, cursor, limit: 50 })) as Page<T>;
      const matching = page.data.filter(matches);
      if (matching.length > 1) throw new Error('Ambiguous Codex message identity');
      if (matching.length === 1) return matching[0];
      cursor = page.nextCursor;
      if (cursor) {
        if (cursors.has(cursor) || cursors.size >= 39)
          throw new Error('Incomplete Codex pagination');
        cursors.add(cursor);
      }
    } while (cursor);
  }

  const queued = (rpc: Rpc, ref: QueueRef) =>
    find<QueueItem>(
      rpc,
      'thread/queue/list',
      { threadId: ref.session.sessionId },
      row => row.clientUserMessageId === ref.clientUserMessageId,
    );

  async function checkRuntime(rpc: Rpc, session: SessionRef) {
    const { thread } = (await rpc.request('thread/read', {
      threadId: session.sessionId,
      includeTurns: false,
    })) as {
      thread: { id: string; cwd: string; archived?: boolean };
    };
    if (thread.id !== session.sessionId || thread.cwd !== session.cwd || thread.archived)
      return 'not_loaded';
    const page = (await rpc.request('thread/queue/list', {
      threadId: session.sessionId,
      limit: 1,
    })) as Page<QueueItem>;
    if (!Array.isArray(page.data)) return 'unsupported';
    return 'ready';
  }

  return {
    async check(session, signal, turnId) {
      return useRpc(signal, rpc => checkRuntime(rpc, session)).catch(() => 'unsupported' as const);
    },
    async submit(ref, text, maySubmit, signal): Promise<QueueSubmission> {
      let sent = false;
      try {
        return await useRpc(signal, async rpc => {
          if (signal.aborted || !maySubmit()) return { kind: 'blocked', readiness: 'revoked' };
          const runtime = await checkRuntime(rpc, ref.session);
          if (runtime !== 'ready') return { kind: 'blocked', readiness: runtime };
          const owner = await checkOwner(ref.session, signal);
          if (owner !== 'ready') return { kind: 'blocked', readiness: owner };
          if (signal.aborted || !maySubmit()) return { kind: 'blocked', readiness: 'revoked' };
          sent = true;
          const response = (await rpc.request('thread/queue/add', {
            threadId: ref.session.sessionId,
            clientUserMessageId: ref.clientUserMessageId,
            input: [{ type: 'text', text, text_elements: [] }],
          })) as { queuedSubmission?: QueueItem };
          const item = response.queuedSubmission;
          return item?.clientUserMessageId === ref.clientUserMessageId &&
            typeof item.id === 'string' &&
            item.id
            ? { kind: 'accepted', queueItemId: item.id }
            : { kind: 'uncertain' };
        });
      } catch (error) {
        if (!sent) return { kind: 'blocked', readiness: 'unsupported' };
        return {
          kind:
            error instanceof CodexRpcResponseError && error.code === -32601
              ? 'rejected'
              : 'uncertain',
        };
      }
    },
    async observe(ref, signal, includeProgress): Promise<QueueObservation> {
      return useRpc(signal, async rpc => {
        const turn = await find<Turn>(
          rpc,
          'thread/turns/list',
          { threadId: ref.session.sessionId, itemsView: 'full' },
          row =>
            row.items.some(
              item => item.type === 'userMessage' && item.clientId === ref.clientUserMessageId,
            ),
        );
        if (turn) {
          if (
            typeof turn.id !== 'string' ||
            !turn.id ||
            turn.items.filter(item => item.type === 'userMessage').length !== 1
          )
            return { kind: 'unresolved' } as const;
          const { id: turnId, completedAt, startedAt } = turn;
          const ended =
            typeof completedAt === 'number' &&
            Number.isSafeInteger(completedAt) &&
            completedAt > 0 &&
            (startedAt == null || completedAt >= startedAt);
          if (turn.status === 'failed') {
            const info = turn.error?.codexErrorInfo;
            const connectionFailed =
              ended &&
              !!info &&
              typeof info === 'object' &&
              Object.hasOwn(info, 'httpConnectionFailed');
            return { kind: 'failed', turnId, ended, connectionFailed } as const;
          }
          if (turn.status === 'completed') {
            const answers = turn.items.filter(
              item =>
                item.type === 'agentMessage' && item.phase === 'final_answer' && item.text?.trim(),
            );
            return answers.length === 1
              ? ({ kind: 'completed', turnId, text: answers[0].text! } as const)
              : ({ kind: 'finished', turnId } as const);
          }
          if (turn.status === 'interrupted' && ended)
            return { kind: 'interrupted', turnId } as const;
          if (ended) return { kind: 'finished', turnId } as const;
          if (turn.status === 'inProgress' || turn.status === 'interrupted') {
            // An independent reader may show an unfinished turn as interrupted.
            if (includeProgress)
              for (let i = turn.items.length - 1; i >= 0; i--) {
                const item = turn.items[i];
                if (
                  item.type !== 'agentMessage' ||
                  item.phase !== 'commentary' ||
                  typeof item.text !== 'string'
                )
                  continue;
                const summary = summarizeProgress(item.text);
                if (summary) return { kind: 'incomplete', turnId, summary } as const;
              }
            return { kind: 'incomplete', turnId } as const;
          }
          return { kind: 'unresolved' } as const;
        }
        const pending = await queued(rpc, ref);
        return typeof pending?.id === 'string' &&
          pending.id &&
          (!ref.queueItemId || ref.queueItemId === pending.id)
          ? ({ kind: 'queued', queueItemId: pending.id } as const)
          : ({ kind: 'unresolved' } as const);
      }).catch(() => ({ kind: 'unresolved' }));
    },
    async withdraw(ref, signal) {
      return useRpc(signal, async rpc => {
        const item = await queued(rpc, ref);
        if (!item?.id || (ref.queueItemId && item.id !== ref.queueItemId)) return 'unconfirmed';
        const result = (await rpc.request('thread/queue/delete', {
          threadId: ref.session.sessionId,
          queuedSubmissionId: item.id,
        })) as { deleted?: boolean };
        return result.deleted === true ? 'withdrawn' : 'unconfirmed';
      }).catch(() => 'unconfirmed');
    },
  };
}
