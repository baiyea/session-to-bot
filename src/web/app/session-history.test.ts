import { ROBOT_MESSAGE_RETENTION_MS } from '../../lib/identity';
import { expect, it } from 'vitest';
import { type RobotMessage, type SessionWorkspace } from '../../core/models';
import { applyLatest, applyOlder, refreshSegments, type DetailView } from './session-history';

const now = Date.now();
const msg = (id: number, occurredAt = now): RobotMessage => ({
  id,
  occurredAt,
  text: String(id),
  speaker: '林',
  chatName: '群',
  direction: 'in',
});
const detail: SessionWorkspace = {
  agentStatus: 'available',
  channels: [],
  binding: {
    id: 'old',
    robotId: 'r',
    robotName: '助手',
    status: 'connected',
    channel: 'dingtalk',
    executionMode: 'desktop-queue',
    executionRevision: 2,
  },
};
const cursor = { occurredAt: now, id: 2 };
const current: DetailView = {
  detail,
  expanded: true,
  history: {
    bindingId: 'old',
    items: [msg(3), msg(2)],
    nextCursor: cursor,
  },
};

it('clears history and cursor if the binding disappears during the latest read', () => {
  expect(applyLatest(current, detail, { items: [] })?.history).toBeUndefined();
  expect(
    applyLatest(current, detail, { bindingId: 'new', items: [msg(8)] })?.history,
  ).toBeUndefined();
});

it('trusts a complete snapshot and discards the old cursor and removed records', () => {
  const latest = { bindingId: 'old', items: [msg(3)] };
  expect(applyLatest(current, detail, latest)?.history).toEqual(latest);
});

it('merges overlapping pages once, retaining the latest data and oldest cursor', () => {
  const updated = { ...msg(3), text: 'new' };
  const result = applyLatest(current, detail, {
    bindingId: 'old',
    items: [msg(4), updated],
    nextCursor: msg(3),
  });
  expect(result?.history).toEqual({
    bindingId: 'old',
    items: [msg(4), updated, msg(2)],
    nextCursor: cursor,
  });
});

it('restarts paging after a gap and ignores older responses from a stale cursor or revision', () => {
  const latest = { bindingId: 'old', items: [msg(8)], nextCursor: msg(8) };
  const next = applyLatest(current, detail, latest);
  expect(next?.history).toEqual(latest);
  expect(applyOlder(next, current.history!, { bindingId: 'old', items: [msg(1)] })).toBe(next);
  const stale = { ...detail, binding: { ...detail.binding!, executionRevision: 1 } };
  expect(applyLatest(current, stale, latest)).toBe(current);
});

it('drops expired records and never blends pages from different bindings', () => {
  const older = { bindingId: 'old', items: [msg(1), msg(0, now - ROBOT_MESSAGE_RETENTION_MS)] };
  expect(applyOlder(current, current.history!, older)?.history?.items).toEqual([
    msg(3),
    msg(2),
    msg(1),
  ]);
  expect(
    applyOlder(current, current.history!, { ...older, bindingId: 'new' })?.history,
  ).toBeUndefined();
  const stale = { ...current.history!, bindingId: 'previous' };
  expect(applyOlder(current, stale, older)).toBe(current);
});

it('also refreshes loaded segments outside the latest page without changing the oldest cursor', async () => {
  const segment: RobotMessage = { ...msg(2), direction: 'out', deliveryState: 'waiting' };
  const old = { ...current, history: { ...current.history!, items: [msg(3), segment] } };
  const latest = { bindingId: 'old', items: [msg(4), msg(3)], nextCursor: msg(3) };
  const next = await refreshSegments(old, latest, 0, async before => {
    expect(before).toEqual({ id: 3, occurredAt: now });
    return { bindingId: 'old', items: [{ ...segment, deliveryState: 'submitted' }, msg(1)] };
  });
  expect(next?.items.at(-1)).toMatchObject({ id: 2, deliveryState: 'submitted' });
  expect(applyLatest(old, detail, next)?.history?.nextCursor).toEqual(cursor);
});
