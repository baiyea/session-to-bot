import { it, expect, vi } from 'vitest';
import { openStore } from '../infrastructure/sqlite/store.js';
import { createDispatcher } from './dispatcher.js';
import { workerKey, indexPorts } from './registry.js';
import type { AgentPort } from '../core/ports.js';
it.each(['executing', 'reply_ready', 'sending', 'cancelling'])(
  'never starts twice after %s',
  async state => {
    const store = openStore(':memory:');
    const session = { agent: 'A', sessionId: 's', cwd: 'project' };
    const result = { status: 'completed' as const, text: 'verified' };
    const port: AgentPort = {
      id: 'A',
      name: 'agent',
      mode: 'x',
      listSessions: async () => [],
      prepare: () => ({}),
      start: vi.fn(),
      recover: vi.fn(async () => result),
      cancel: vi.fn(async () => true),
    };
    const sendText = vi.fn();
    const b = createDispatcher({ store, agents: indexPorts([port]), sendText });
    try {
      store.bindSession('r', session, 'x');
      store.accept({
        chat: { robotId: 'r', chatId: 'c' },
        messageId: 'm',
        chatName: 'c',
        senderId: 't',
        senderName: 't',
        replyTarget: { type: 'direct', id: 't' },
        text: 'x',
      });
      const id = store.pendingFor(workerKey(session))!.id;
      store.beginExecution(id, 'u', {});
      if (state === 'reply_ready' || state === 'sending') store.saveResult(id, result);
      if (state === 'sending') store.beginReply(id);
      if (state === 'cancelling') store.requestCancellations();
      store.recoverInterrupted();
      b.start();
      await b.idle();
      expect(port.start).not.toHaveBeenCalled();
      expect(port.recover).toHaveBeenCalledTimes(Number(state === 'executing'));
      expect(sendText).toHaveBeenCalledTimes(Number(['executing', 'reply_ready'].includes(state)));
    } finally {
      await b.stop();
      store.close();
    }
  },
);
