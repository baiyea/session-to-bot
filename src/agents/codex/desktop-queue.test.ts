import { expect, it, vi } from 'vitest';
import { createDesktopQueue } from './desktop-queue.js';
import type { Rpc } from './app-server.js';

const ref = {
  session: { agent: 'codex' as const, sessionId: 'session', cwd: '/project' },
  clientUserMessageId: 'ours',
};
const signal = new AbortController().signal;

it('rediscovers the live Desktop path on update and inherits its permissions', async () => {
  let writer = { executable: 'D:\\old\\codex.exe', identity: '42:1' };
  const paths: string[] = [];
  const calls: string[] = [];
  const adapter = createDesktopQueue(
    async () => writer,
    path => {
      paths.push(path);
      return {
        async request(method) {
          calls.push(method);
          if (method === 'thread/read') return { thread: { id: 'session', cwd: '/project' } };
          if (method === 'thread/queue/add')
            return { queuedSubmission: { id: 'q', clientUserMessageId: 'ours' } };
          return { data: [], nextCursor: null };
        },
        close() {},
        notify() {},
        onMessage() {},
        respond() {},
        reject() {},
        onClose() {},
      };
    },
  );
  expect(await adapter.check(ref.session, signal)).toBe('ready');
  writer = { executable: 'E:\\新版本\\codex.exe', identity: '42:2' };
  expect(await adapter.submit(ref, 'text', () => true, signal)).toEqual({
    kind: 'accepted',
    queueItemId: 'q',
  });
  expect(paths).toEqual(['D:\\old\\codex.exe', writer.executable]);
  expect(calls).not.toContain('configRequirements/read');
  expect(calls).not.toContain('thread/resume');
  expect(calls).not.toContain('turn/start');
});

it('does not submit when a PID is reused while checking the thread', async () => {
  let generation = 0;
  const request = vi.fn(async (method: string) =>
    method === 'thread/read' ? { thread: { id: 'session', cwd: '/project' } } : { data: [] },
  );
  const adapter = createDesktopQueue(
    async () => ({ executable: 'codex.exe', identity: '42:' + generation++ }),
    () => ({
      request,
      close() {},
      notify() {},
      onMessage() {},
      respond() {},
      reject() {},
      onClose() {},
    }),
  );
  expect((await adapter.submit(ref, 'text', () => true, signal)).kind).toBe('blocked');
  expect(request.mock.calls.flat()).not.toContain('thread/queue/add');
});

it('does not fall back to PATH for an unloaded or ambiguous session', async () => {
  const open = vi.fn();
  for (const reason of ['not_loaded', 'unsupported'] as const) {
    const queue = createDesktopQueue(async () => reason, open);
    expect(await queue.check(ref.session, signal)).toBe(reason);
    expect(await queue.observe(ref, signal)).toEqual({ kind: 'unresolved' });
    expect(await queue.withdraw(ref, signal)).toBe('unconfirmed');
  }
  expect(open).not.toHaveBeenCalled();
});

function fixture(respond: Rpc['request']) {
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'thread/queue/list' && params.limit === 1) return { data: [] };
    if (method === 'thread/read') return { thread: { id: 'session', cwd: '/project' } };
    if (method === 'thread/turns/list' && params.itemsView === 'summary') return { data: [] };
    return respond(method, params);
  });
  const close = vi.fn();
  const rpc: Rpc = {
    request,
    close,
    notify: vi.fn(),
    respond: vi.fn(),
    reject: vi.fn(),
    onMessage: vi.fn(),
    onClose: vi.fn(),
  };
  const adapter = createDesktopQueue(
    async () => ({ executable: 'codex', identity: '42' }),
    () => rpc,
  );
  return { adapter, request, close };
}

it('checks the current binding again before submitting', async () => {
  const { adapter, request, close } = fixture(async () => ({}));
  expect(await adapter.submit(ref, 'text', () => false, signal)).toEqual({
    kind: 'blocked',
    readiness: 'revoked',
  });
  expect(request.mock.calls.some(([method]) => method === 'thread/queue/add')).toBe(false);
  expect(close).toHaveBeenCalledOnce();
});

it('uses the client message ID and rejects a reply shared by two user items', async () => {
  const origin = { type: 'userMessage', clientId: 'ours' };
  const answer = { type: 'agentMessage', phase: 'final_answer', text: 'answer' };
  const turns = [
    { id: 'other', status: 'completed', items: [{ ...origin, clientId: 'desktop' }, answer] },
    { id: 'one', status: 'completed', items: [origin, answer] },
  ];
  const { adapter } = fixture(async method =>
    method === 'thread/turns/list' ? { data: turns, nextCursor: null } : {},
  );
  expect(await adapter.observe(ref, signal)).toEqual({
    kind: 'completed',
    turnId: 'one',
    text: 'answer',
  });
  turns[1].items.push({ ...origin, clientId: 'desktop' });
  expect(await adapter.observe(ref, signal)).toEqual({ kind: 'unresolved' });
});

it('treats a lost response after submission as uncertain', async () => {
  const { adapter } = fixture(async method => {
    if (method === 'thread/queue/add') throw new Error('closed after send');
    return {};
  });
  expect(await adapter.submit(ref, 'text', () => true, signal)).toEqual({ kind: 'uncertain' });
});

it('only withdraws the exact queue item and verifies the receipt', async () => {
  const { adapter, request } = fixture(async method => {
    if (method === 'thread/queue/list')
      return { data: [{ id: 'queue-id', clientUserMessageId: 'ours' }], nextCursor: null };
    return { deleted: false };
  });
  expect(await adapter.withdraw({ ...ref, queueItemId: 'other' }, signal)).toBe('unconfirmed');
  expect(request.mock.calls.some(([method]) => method === 'thread/queue/delete')).toBe(false);
  expect(await adapter.withdraw(ref, signal)).toBe('unconfirmed');
  expect(request).toHaveBeenCalledWith('thread/queue/delete', {
    threadId: 'session',
    queuedSubmissionId: 'queue-id',
  });
});

it('can withdraw exactly its own item after Desktop unloads the thread', async () => {
  const queue = createDesktopQueue(
    async session => (session ? 'not_loaded' : { executable: 'desktop', identity: 'p' }),
    () => ({
      async request(method) {
        if (method === 'thread/queue/list')
          return { data: [{ id: 'q', clientUserMessageId: 'ours' }] };
        if (method === 'thread/queue/delete') return { deleted: true };
        return {};
      },
      notify() {},
      respond() {},
      reject() {},
      close() {},
      onMessage() {},
      onClose() {},
    }),
  );
  expect(await queue.withdraw({ ...ref, queueItemId: 'q' }, signal)).toBe('withdrawn');
  expect(await queue.withdraw({ ...ref, queueItemId: 'other' }, signal)).toBe('unconfirmed');
  expect(await queue.submit(ref, 'text', () => true, signal)).toEqual({
    kind: 'blocked',
    readiness: 'not_loaded',
  });
});
