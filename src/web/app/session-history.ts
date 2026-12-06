import { ROBOT_MESSAGE_RETENTION_MS } from '../../lib/identity.ts';
import {
  type RobotMessage,
  type SessionWorkspace as WorkspaceDetail,
  type WorkspaceHistory,
} from '../../core/models.ts';

function mergeMessages(...pages: RobotMessage[][]) {
  const cutoff = Date.now() - ROBOT_MESSAGE_RETENTION_MS;
  const messages = new Map<number, RobotMessage>();
  for (const page of pages) {
    for (const message of page) {
      if (message.occurredAt > cutoff) messages.set(message.id, message);
    }
  }
  return [...messages.values()].sort((a, b) => b.occurredAt - a.occurredAt || b.id - a.id);
}

export type DetailView = {
  detail: WorkspaceDetail;
  history?: WorkspaceHistory;
  expanded?: boolean;
};

// Rotate through outstanding loaded segments with at most one extra page per poll.
// An in-flight segment can move from unknown to submitted once its receipt arrives.
export async function refreshSegments(
  current: DetailView | undefined,
  latest: WorkspaceHistory,
  poll: number,
  read: (cursor: NonNullable<WorkspaceHistory['nextCursor']>) => Promise<WorkspaceHistory>,
): Promise<WorkspaceHistory> {
  const history = current?.history;
  if (
    !current?.expanded ||
    !history ||
    history.bindingId !== latest.bindingId ||
    !latest.nextCursor
  )
    return latest;
  const end = history.items.findIndex(item => item.id === latest.nextCursor!.id);
  if (end < 0) return latest;
  const open = history.items
    .slice(end + 1)
    .filter(
      ({ deliveryState }) =>
        deliveryState === 'waiting' || deliveryState === 'pending' || deliveryState === 'unknown',
    );
  if (!open.length) return latest;
  const position = history.items.indexOf(open[poll % open.length]);
  const { id, occurredAt } = history.items[position - 1];
  const older = await read({ id, occurredAt });
  if (older.bindingId !== latest.bindingId) return older;
  const ids = new Set(open.map(item => item.id));
  return { ...latest, items: [...latest.items, ...older.items.filter(item => ids.has(item.id))] };
}

export function applyLatest(
  current: DetailView | undefined,
  detail: WorkspaceDetail,
  latest: WorkspaceHistory,
) {
  const binding = detail.binding;
  if (!binding || current?.detail.binding?.id !== binding.id) return current;
  if (latest.bindingId !== binding.id) return undefined;
  if (current.detail.binding.executionRevision > binding.executionRevision) return current;

  const history = current.history;
  if (current.expanded && history?.bindingId === binding.id && latest.nextCursor) {
    const ids = new Set(latest.items.map(item => item.id));
    if (history.items.some(item => ids.has(item.id))) {
      return {
        detail,
        expanded: true,
        history: { ...history, items: mergeMessages(history.items, latest.items) },
      };
    }
  }
  return { detail, history: latest };
}

export function applyOlder(
  current: DetailView | undefined,
  requested: WorkspaceHistory,
  older: WorkspaceHistory,
) {
  const before = requested.nextCursor;
  if (!before || !requested.bindingId || current?.history?.bindingId !== requested.bindingId)
    return current;
  if (older.bindingId !== requested.bindingId) return undefined;
  const cursor = current.history.nextCursor;
  if (cursor?.id !== before.id || cursor.occurredAt !== before.occurredAt) return current;
  return {
    ...current,
    expanded: true,
    history: { ...older, items: mergeMessages(older.items, current.history.items) },
  };
}
