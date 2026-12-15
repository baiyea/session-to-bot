import { it, expect, vi } from 'vitest';
import { execute } from './adapter.js';
it('tracks the same request and checks the Desktop writer again before returning its final answer', async () => {
  const session = { agent: 'codex', sessionId: 'S', cwd: '/example' };
  const ref = { session, clientUserMessageId: 'id' };
  const q = {
    check: vi.fn(async () => 'ready'),
    submit: vi.fn(async () => ({ kind: 'accepted', queueItemId: 'item' })),
    observe: vi.fn(async () => ({ kind: 'completed', turnId: 'turn', text: 'answer' })),
  };
  expect(await execute(q, ref, 'question')).toEqual({ success: true, text: 'answer' });
  expect(q.check).toHaveBeenLastCalledWith(session, expect.any(AbortSignal), 'turn');
  expect(q.observe.mock.calls[0][0]).toMatchObject({
    queueItemId: 'item',
    clientUserMessageId: 'id',
  });
});
it('does not submit to an offline Desktop', async () => {
  const q = { check: vi.fn(async () => 'not_loaded'), submit: vi.fn() };
  expect(await execute(q, { session: {} }, 'question')).toMatchObject({
    success: false,
    code: 'not_loaded',
  });
  expect(q.submit).not.toHaveBeenCalled();
});
