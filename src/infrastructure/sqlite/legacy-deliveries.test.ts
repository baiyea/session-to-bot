import { it, expect } from 'vitest';
import { convert } from './legacy-deliveries.js';
const snapshot = {
  id: 'b',
  robotId: 'r',
  executionRevision: 0,
  executionMode: 'desktop-queue',
  session: { agent: 'codex', sessionId: 'x', cwd: 'dir' },
};
const row = {
  id: 1,
  robot_id: 'r',
  session_id: 'x',
  binding: JSON.stringify(snapshot),
  message: JSON.stringify({
    chat: { robotId: 'r' },
    replyTarget: { type: 'group', id: 'x' },
    text: 'test',
  }),
  updated_at: Date.now(),
  observe_until: 111,
  client_user_message_id: 'x',
};
it.each([
  ['pending', 'pending'],
  ['shared_submitting', 'executing'],
  ['shared_observing', 'executing'],
  ['shared_withdrawing', 'cancelling'],
  ['running', 'uncertain'],
  ['shared_sending', 'uncertain'],
  ['unrecognized', 'held'],
])('maps %s without replay', (status, next) => {
  const result = convert({ ...row, status }, snapshot);
  expect(result.status).toBe(next);
  if (next === 'executing')
    expect(result.checkpoint).toMatchObject({ clientUserMessageId: 'x', observeUntil: 111 });
});
it('rejects bad snapshots and never reroutes a revoked task', () => {
  expect(() => convert({ ...row, status: 'pending', binding: '{}' }, snapshot)).toThrow();
  expect(convert({ ...row, status: 'pending' }, undefined).status).toBe('binding_changed');
  expect(
    convert({ ...row, status: 'shared_submitting', client_user_message_id: null }, snapshot).status,
  ).toBe('uncertain');
  expect(convert({ ...row, status: 'pending', updated_at: 0 }, snapshot).status).toBe('expired');
});

it('validates the draft prefix and quarantines ambiguous execution modes', () => {
  const agent = {
    ...snapshot,
    executionMode: 'claude-resume',
    session: { ...snapshot.session, agent: 'claude' },
  };
  const pending = { ...row, status: 'pending' };
  expect(
    convert({ ...pending, binding: JSON.stringify(agent), session_id: 'claude:x' }, agent),
  ).toMatchObject({ agent: 'claude', sessionId: 'x', status: 'pending' });
  expect(() => convert({ ...pending, session_id: 'claude:x' }, snapshot)).toThrow();
  expect(
    convert(
      { ...pending, binding: JSON.stringify({ ...snapshot, executionMode: 'direct' }) },
      snapshot,
    ).status,
  ).toBe('held');
  expect(convert({ ...pending, updated_at: Date.now() - 90 * 86400000 }, snapshot).status).toBe(
    'expired',
  );
  expect(
    convert({ ...pending, status: 'shared_observing' }, { ...snapshot, id: 'new' }).status,
  ).toBe('cancelling');
});
