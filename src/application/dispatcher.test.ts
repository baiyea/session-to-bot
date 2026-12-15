import { describe, expect, it, vi } from 'vitest';
import { createDispatcher } from './dispatcher.js';
import { codexPort } from '../agents/codex/adapter.js';
import { claudePort } from '../agents/claude/adapter.js';
import { indexPorts } from './registry.js';
function createBridge(
  options: Omit<Parameters<typeof createDispatcher>[0], 'agents'> & {
    desktopQueue?: DesktopQueueAdapter;
    claude?: Parameters<typeof claudePort>[0];
  },
) {
  return createDispatcher({
    ...options,
    agents: indexPorts([
      codexPort({ listSessions: async () => [] }, options.desktopQueue),
      claudePort(options.claude),
    ]),
  });
}
import { openStore } from '../infrastructure/sqlite/store.js';
import type { DesktopQueueAdapter } from '../agents/codex/contracts.js';
import type { InboundMessage } from '../core/models.js';

const chat = { robotId: 'robot', chatId: 'group' };
const session = { agent: 'codex' as const, sessionId: 'work', cwd: process.cwd() };
const message = (messageId: string, senderId = 'owner'): InboundMessage => ({
  chat,
  chatName: 'Group',
  senderId,
  senderName: senderId,
  messageId,
  text: messageId,
  replyTarget: { type: 'group', id: chat.chatId },
});

type TurnResult = { kind: 'completed'; text: string } | { kind: 'not_loaded' };
function fakeQueue(
  execute: (id: string, text: string) => Promise<TurnResult>,
): DesktopQueueAdapter {
  const answers = new Map<string, string>();
  return {
    check: async () => 'ready',
    async submit(ref, text) {
      const result = await execute(ref.session.sessionId, text);
      if (result.kind === 'not_loaded') return { kind: 'blocked', readiness: 'not_loaded' };
      answers.set(ref.clientUserMessageId, result.text);
      return { kind: 'accepted', queueItemId: ref.clientUserMessageId };
    },
    observe: async ref => ({
      kind: 'completed',
      turnId: 'turn',
      text: answers.get(ref.clientUserMessageId)!,
    }),
    withdraw: async () => 'withdrawn',
  };
}

function fixture(canDeliver?: (robotId: string) => boolean) {
  const store = openStore(':memory:');
  const execute = vi.fn(async (): Promise<TurnResult> => ({ kind: 'completed', text: 'reply' }));
  const sendText = vi.fn(async () => {});
  const bridge = createBridge({ store, desktopQueue: fakeQueue(execute), sendText, canDeliver });
  return { store, bridge, execute, sendText };
}

it.each(['ready', 'unsupported'] as const)(
  'checks the recovered original turn before replying to its group (%s)',
  async readiness => {
    const store = openStore(':memory:');
    const binding = store.bindSession(chat.robotId, session, 'desktop-queue');
    store.accept(message('recover'));
    const { id } = store.pendingFor(JSON.stringify([session.agent, session.sessionId]))!;
    store.beginExecution(id, 'client', {
      version: 1,
      clientUserMessageId: 'client',
      observeUntil: Date.now() + 5000,
    });
    store.recoverInterrupted();
    const desktopQueue: DesktopQueueAdapter = {
      check: vi.fn(async () => readiness),
      submit: vi.fn(async () => ({ kind: 'accepted', queueItemId: 'queue' }) as const),
      observe: vi.fn(
        async () => ({ kind: 'completed', turnId: 'turn', text: 'shared reply' }) as const,
      ),
      withdraw: async () => 'unconfirmed',
    };
    const sendText = vi.fn<Parameters<typeof createBridge>[0]['sendText']>(
      async (_robot, _target, text, _current, onSent) => {
        onSent(0, text, Date.now());
      },
    );
    const bridge = createBridge({ store, desktopQueue, sendText });
    try {
      bridge.start();
      await bridge.idle();
      expect(desktopQueue.submit).not.toHaveBeenCalled();
      expect(desktopQueue.observe).toHaveBeenCalledWith(
        expect.objectContaining({ clientUserMessageId: 'client' }),
        expect.anything(),
      );
      expect(desktopQueue.check).toHaveBeenCalledWith(session, expect.anything(), 'turn');
      expect(sendText).toHaveBeenCalledWith(
        'robot',
        { type: 'group', id: 'group' },
        readiness === 'ready' ? 'shared reply' : '本次结果未知，请在桌面查看。',
        expect.any(Function),
        expect.any(Function),
      );
      expect(store.deliveryStatus('robot', 'recover')).toBe(
        readiness === 'ready' ? 'completed' : 'uncertain',
      );
      expect(store.listRobotMessages(binding.id).items[0].origin).toBe(
        readiness === 'ready' ? 'agent' : 'system',
      );
    } finally {
      await bridge.stop();
      store.close();
    }
  },
);

it('executes Claude once without using the desktop queue and preserves its history', async () => {
  const store = openStore(':memory:');
  const ref = { ...session, agent: 'claude' as const };
  const binding = store.bindSession(chat.robotId, ref, 'claude-resume');
  const execute = vi.fn(async () => ({ status: 'completed' as const, text: 'Claude reply' }));
  const bridge = createBridge({
    store,
    claude: { listSessions: async () => [], execute },
    sendText: async (_id, _target, text, _current, sent) => sent(0, text, Date.now()),
  });
  try {
    expect(store.getRobotBinding(chat.robotId)?.executionMode).toBe('claude-resume');
    bridge.start();
    await bridge.accept(message('one'));
    await bridge.accept(message('one'));
    await bridge.idle();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.listRobotMessages(binding.id).items[0]).toMatchObject({
      text: 'Claude reply',
      origin: 'agent',
    });
  } finally {
    await bridge.stop();
    store.close();
  }
});

it('resumes an unfinished pause without replaying the active task or losing queued work', async () => {
  const { store, bridge, execute } = fixture();
  const active = Promise.withResolvers<TurnResult>();
  execute.mockReturnValueOnce(active.promise);
  try {
    store.bindSession(chat.robotId, session, 'desktop-queue');
    bridge.start();
    await bridge.accept(message('active'));
    await vi.waitFor(() => expect(store.deliveryStatus('robot', 'active')).toBe('executing'));
    await bridge.accept(message('queued'));
    const drained = bridge.quiesce();
    try {
      await expect(bridge.accept(message('retry'))).rejects.toThrow();
      expect(store.deliveryStatus('robot', 'retry')).toBeUndefined();
      bridge.start();
      await expect(bridge.accept(message('retry'))).rejects.toThrow();
      bridge.resume();
      await bridge.accept(message('retry'));
    } finally {
      active.resolve({ kind: 'completed', text: 'original result' });
      await drained;
    }
    await bridge.idle();
    for (const id of ['active', 'queued', 'retry'])
      expect(store.deliveryStatus('robot', id)).toBe('completed');
    expect(execute.mock.calls).toEqual([
      [session.sessionId, 'active'],
      [session.sessionId, 'queued'],
      [session.sessionId, 'retry'],
    ]);
  } finally {
    active.resolve({ kind: 'completed', text: 'original result' });
    await bridge.stop();
    store.close();
  }
});

describe('message bridge', () => {
  it('ignores_duplicate_events and discovers unbound chats', async () => {
    const { store, bridge, execute, sendText } = fixture();
    bridge.start();
    await bridge.accept(message('announce'));
    expect(store.listChats()[0]?.senders).toEqual([{ id: 'owner', name: 'owner' }]);
    store.bindSession(chat.robotId, session, 'desktop-queue');
    await Promise.all([bridge.accept(message('one')), bridge.accept(message('one'))]);
    await bridge.idle();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledWith(
      'robot',
      { type: 'group', id: 'group' },
      'reply',
      expect.any(Function),
      expect.any(Function),
    );
    store.close();
  });

  it('reports an unloaded session to the original chat without changing its binding', async () => {
    const { store, bridge, execute, sendText } = fixture();
    try {
      const binding = store.bindSession(chat.robotId, session, 'desktop-queue');
      execute.mockResolvedValue({ kind: 'not_loaded' });
      bridge.start();
      await bridge.accept(message('writer-in-use'));
      await bridge.idle();
      expect(sendText).toHaveBeenCalledWith(
        chat.robotId,
        { type: 'group', id: chat.chatId },
        expect.stringContaining('打开该会话后重发'),
        expect.any(Function),
        expect.any(Function),
      );
      expect(store.deliveryStatus(chat.robotId, 'writer-in-use')).toBe('not_loaded');
      expect(store.getRobotBinding(chat.robotId)).toEqual(binding);
    } finally {
      await bridge.stop();
      store.close();
    }
  });

  it('serializes messages to the same session from different senders', async () => {
    const { store, bridge, execute, sendText } = fixture();
    store.bindSession(chat.robotId, session, 'desktop-queue');
    let simultaneous = 0;
    let maxConcurrentForSession = 0;
    execute.mockImplementation(async () => {
      simultaneous++;
      maxConcurrentForSession = Math.max(maxConcurrentForSession, simultaneous);
      await new Promise<void>(resolve => setImmediate(resolve));
      simultaneous--;
      return { kind: 'completed', text: 'reply' };
    });
    bridge.start();
    await Promise.all([
      bridge.accept(message('1')),
      bridge.accept(message('2')),
      bridge.accept(message('3', 'other')),
    ]);
    await bridge.idle();
    expect(maxConcurrentForSession).toBe(1);
    expect(execute).toHaveBeenCalledTimes(3);
    expect(sendText).toHaveBeenCalledTimes(3);
    store.close();
  });

  it('holds recovered messages until their robot can reply', async () => {
    let connected = false;
    const { store, bridge, execute, sendText } = fixture(() => connected);
    store.bindSession(chat.robotId, session, 'desktop-queue');
    await bridge.accept(message('offline'));
    bridge.start();
    await bridge.idle();
    expect(execute).not.toHaveBeenCalled();
    expect(store.deliveryStatus(chat.robotId, 'offline')).toBe('pending');
    connected = true;
    bridge.wake();
    await bridge.idle();
    expect(sendText).toHaveBeenCalledOnce();
    store.close();
  });

  it('does not begin sending a completed answer after stop', async () => {
    const { store, bridge, execute, sendText } = fixture();
    store.bindSession(chat.robotId, session, 'desktop-queue');
    let finish: (value: TurnResult) => void = () => {};
    execute.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );
    bridge.start();
    await bridge.accept(message('one'));
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
    const stopping = bridge.stop();
    finish({ kind: 'completed', text: 'late reply' });
    await stopping;
    expect(sendText).not.toHaveBeenCalled();
    expect(store.deliveryStatus(chat.robotId, 'one')).toBe('withdrawn');
    store.close();
  });

  it('drops_reply_after_rebind', async () => {
    const { store, bridge, execute, sendText } = fixture();
    store.bindSession(chat.robotId, session, 'desktop-queue');
    execute.mockImplementation(async () => {
      store.unbindSession(chat.robotId);
      store.bindSession(chat.robotId, { ...session, sessionId: 'new' }, 'desktop-queue');
      return { kind: 'completed', text: 'private result' };
    });
    bridge.start();
    await bridge.accept(message('one'));
    await bridge.idle();
    expect(sendText).not.toHaveBeenCalled();
    expect(store.lastDelivery()?.status).toBe('withdrawn');
    store.close();
  });

  it('recovers_pending_without_replaying_in_flight', async () => {
    const { store, bridge, execute } = fixture();
    store.bindSession(chat.robotId, session, 'desktop-queue');
    await bridge.accept(message('unknown'));
    store.saveResult(store.pendingFor(JSON.stringify([session.agent, session.sessionId]))!.id, {
      status: 'completed',
      text: 'answer',
    });
    store.beginReply(store.pendingFor(JSON.stringify([session.agent, session.sessionId]))!.id);
    await bridge.accept(message('queued'));
    store.recoverInterrupted();
    bridge.start();
    await bridge.idle();
    expect(execute.mock.calls.map(call => call[1])).toEqual(['queued']);
    expect(store.deliveryStatus(chat.robotId, 'unknown')).toBe('uncertain');
    store.close();
  });

  it('archives confirmed chunks even if a later send fails', async () => {
    const store = openStore(':memory:');
    store.bindSession(chat.robotId, session, 'desktop-queue');
    const bridge = createBridge({
      store,
      desktopQueue: fakeQueue(async () => ({ kind: 'completed', text: 'full reply' })),
      async sendText(_robot, _target, _text, _current, onSent) {
        onSent(0, 'confirmed chunk', Date.now());
        throw new Error('next chunk failed');
      },
    });
    try {
      bridge.start();
      await bridge.accept(message('question'));
      await bridge.idle();
      const archived = store.listRobotMessages(store.getSessionBinding(session)!.id).items;
      expect(archived[0].origin).toBe('agent');
      expect(archived.map(item => [item.direction, item.text])).toEqual([
        ['out', 'confirmed chunk'],
        ['in', 'question'],
      ]);
      expect(store.lastDelivery()?.status).toBe('uncertain');
    } finally {
      await bridge.stop();
      store.close();
    }
  });

  it('marks a confirmed send with a failed archive as uncertain and does not replay it', async () => {
    const store = openStore(':memory:');
    store.bindSession(chat.robotId, session, 'desktop-queue');
    const execute = vi.fn(async (): Promise<TurnResult> => ({ kind: 'completed', text: 'reply' }));
    const archive = vi.spyOn(store, 'recordSent').mockImplementation(() => {
      throw new Error('disk full');
    });
    const bridge = createBridge({
      store,
      desktopQueue: fakeQueue(execute),
      async sendText(_robot, _target, text, _current, onSent) {
        onSent(0, text, Date.now());
      },
    });
    try {
      bridge.start();
      await bridge.accept(message('question'));
      await bridge.idle();
      expect(store.deliveryStatus(chat.robotId, 'question')).toBe('uncertain');
      await bridge.stop();
      store.recoverInterrupted();
      bridge.start();
      await bridge.idle();
      expect(execute).toHaveBeenCalledOnce();
    } finally {
      archive.mockRestore();
      await bridge.stop();
      store.close();
    }
  });
});
