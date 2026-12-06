import { it, expect, vi } from 'vitest';
import { openStore } from '../infrastructure/sqlite/store.js';
import { createRuntime } from './runtime.js';
import { indexPorts } from './registry.js';
import type { AgentPort, ChannelPort } from '../core/ports.js';
import type { InboundMessage } from '../core/models.js';
it('routes four independent combinations and rejects spoofed input', async () => {
  const store = openStore(':memory:');
  const inputs = new Map<string, (msg: InboundMessage) => Promise<void>>();
  const sent: string[] = [];
  const providers = indexPorts(
    ['X', 'Y'].map((id): ChannelPort => ({
      id,
      name: id,
      pendingName: id,
      needsName: () => false,
      validate: v => v,
      account: v => String(v.account),
      publicId: () => '',
      publicError: () => '',
      connection: r => ({
        connected: true,
        async connect(fn) {
          inputs.set(r, fn);
        },
        async disconnect() {},
        async sendText(target, text) {
          sent.push([id, r, target.id, text].join(':'));
        },
      }),
    })),
  );
  const agents = indexPorts(
    ['A', 'B'].map((id): AgentPort => ({
      id,
      name: id,
      mode: 'test',
      listSessions: async () => [],
      prepare: () => ({}),
      async start(t) {
        expect(Object.keys(t).sort()).toEqual(['attemptId', 'checkpoint', 'session', 'text']);
        return { status: 'completed', text: id + t.session.sessionId };
      },
    })),
  );
  const runtime = createRuntime({
    store,
    agents,
    providers,
    credentials: store.credentials,
    defaultAgent: 'A',
    defaultChannel: 'X',
    openWeb: async () => new URL('http://localhost'),
  });
  try {
    for (const channelId of providers.keys())
      for (const agent of agents.keys()) {
        const id = channelId + agent;
        store.addRobot({ channelId, id, name: id }, agent, { account: agent });
        store.bindSession(id, { agent, sessionId: channelId, cwd: 'test' }, 'test');
      }
    await runtime.handle({ command: 'start' });
    expect(inputs.size).toBe(4);
    for (const [id, receive] of inputs) {
      const msg = {
        chat: { robotId: id, chatId: 'test' },
        senderId: 'user',
        senderName: 'test',
        chatName: 'test',
        messageId: '1',
        text: 'question',
        replyTarget: { type: 'direct' as const, id },
      };
      await expect(receive({ ...msg, chat: { ...msg.chat, robotId: 'wrong' } })).rejects.toThrow();
      await receive(msg);
      await receive(msg);
    }
    await vi.waitFor(() =>
      expect(sent.sort()).toEqual(['X:XA:XA:AX', 'X:XB:XB:BX', 'Y:YA:YA:AY', 'Y:YB:YB:BY']),
    );
  } finally {
    await runtime.stop();
    store.close();
  }
});
it('quiesce waits for an in-flight start and rejects a late start', async () => {
  const store = openStore(':memory:');
  let ready!: () => void;
  const wait = new Promise<void>(r => (ready = r));
  const port: ChannelPort = {
    id: 'X',
    name: 'X',
    pendingName: 'X',
    needsName: () => false,
    validate: v => v,
    account: () => 'a',
    publicId: () => '',
    publicError: () => '',
    connection: () => ({
      connected: true,
      connect: () => wait,
      async disconnect() {},
      async sendText() {},
    }),
  };
  const r = createRuntime({
    store,
    credentials: store.credentials,
    agents: new Map(),
    providers: indexPorts([port]),
    defaultAgent: 'a',
    defaultChannel: 'X',
    openWeb: async () => new URL('http://localhost'),
  });
  store.addRobot({ id: 'r', name: 'r', channelId: 'X' }, 'a', {});
  const start = r.handle({ command: 'start' });
  let done = false;
  const pause = r.handle({ command: 'quiesce' }).then(() => {
    done = true;
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    expect(done).toBe(false);
    ready();
    await Promise.all([start, pause]);
    expect(await r.handle({ command: 'start' })).toMatchObject({ ok: false, code: 'maintenance' });
  } finally {
    ready();
    await r.stop();
    store.close();
  }
});
