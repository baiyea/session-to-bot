import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createDispatcher } from './dispatcher.js';
import { openStore, type BridgeStore } from '../infrastructure/sqlite/store.js';
import { workerKey } from '../lib/identity.js';
import type { InboundMessage } from '../core/models.js';

const day = 86_400_000;
const session = { agent: 'codex', sessionId: 's', cwd: process.cwd() };
const owner = 'user';
const first = '你'.repeat(1000),
  second = '🟢'.repeat(750);
function message(id: string, receivedAt = Date.now(), sender = owner): InboundMessage {
  return {
    chat: { robotId: 'r', chatId: sender },
    senderId: sender,
    senderName: sender,
    chatName: '微信',
    messageId: id,
    text: id,
    replyTarget: { type: 'direct', id: sender, receivedAt, contextToken: 'secret-context-' + id },
  };
}
function setup(store: BridgeStore) {
  store.addRobot({ id: 'r', name: '本人', channelId: 'weixin' }, 'account', {
    userId: owner,
    botId: 'bot',
  });
  return store.bindSession('r', session, 'mode');
}
function bridge(store: BridgeStore, answer: string, sent?: (fragment: string) => void) {
  const execute = vi.fn(async ({ text }: { text: string }) => ({
    status: 'completed' as const,
    text: text === 'old' ? answer : text,
  }));
  const requests: Array<[string, unknown]> = [];
  const worker = createDispatcher({
    store,
    agents: new Map([
      [
        'codex',
        {
          id: 'codex',
          name: 'test',
          mode: 'mode',
          prepare: () => ({}),
          start: execute,
          listSessions: async () => [],
        },
      ],
    ]),
    async sendText(_, target, text, current, record) {
      if (!current()) return false;
      requests.push([text, target.contextToken]);
      sent?.(text);
      record(0, text, Date.now());
      return true;
    },
  });
  worker.start();
  return {
    worker,
    requests,
    execute,
    async receive(m: InboundMessage) {
      await worker.accept(m);
      await worker.idle();
    },
  };
}
function history(store: BridgeStore, id: string) {
  return store
    .listRobotMessages(id)
    .items.reverse()
    .filter(m => m.direction === 'out')
    .map(m => [m.text, m.deliveryState]);
}
afterEach(() => vi.useRealTimers());

it('a negative return without a preflight is not proof that the request stayed local', async () => {
  const store = openStore(':memory:');
  const binding = setup(store);
  const worker = createDispatcher({
    store,
    agents: new Map([
      [
        'codex',
        {
          id: 'codex',
          mode: 'mode',
          name: 'test',
          prepare: () => ({}),
          listSessions: async () => [],
          start: async () => ({ text: 'answer', status: 'completed' as const }),
        },
      ],
    ]),
    sendText: async () => false,
  });
  worker.start();
  await worker.accept(message('old'));
  await worker.idle();
  expect(history(store, binding.id)).toEqual([['answer', 'unknown']]);
  store.close();
});

it('cancels the remainder when the owner unbinds during the first HTTP request', async () => {
  const store = openStore(':memory:');
  const binding = setup(store);
  const b = bridge(store, first + 'tail', () => {
    store.unbindSession('r');
  });
  await b.receive(message('old'));
  expect(history(store, binding.id)).toEqual([
    [first, 'submitted'],
    ['tail', 'cancelled'],
  ]);
  expect(store.deliveryStatus('r', 'old')).toBe('binding_changed');
  store.close();
});

it.each(['dingtalk', 'feishu'])(
  'upgrades v1 history and preserves %s delivery semantics',
  channelId => {
    const dir = mkdtempSync(join(tmpdir(), 'history-'));
    const path = join(dir, 'bridge.sqlite');
    try {
      const old = openStore(path);
      old.addRobot({ id: 'r', name: 'test', channelId }, 'account', {
        appKey: 'key',
        appSecret: 'secret',
      });
      const binding = old.bindSession('r', session, 'mode');
      const msg = message('old');
      old.accept({ ...msg, replyTarget: { type: 'direct', id: 'recipient' } });
      const job = old.pendingFor(workerKey(session))!;
      old.saveResult(job.id, { status: 'completed', text: 'original' });
      old.close();
      const db = new DatabaseSync(path);
      db.exec('ALTER TABLE robot_messages DROP COLUMN delivery_state');
      db.close();
      const store = openStore(path);
      try {
        expect(store.getRobotBinding('r')).toEqual(binding);
        expect(store.credentials.read('r')).toEqual({ appKey: 'key', appSecret: 'secret' });
        expect(store.pendingFor(workerKey(session))?.result.text).toBe('original');
        expect(history(store, binding.id)).toEqual([]);
        store.beginReply(job.id);
        store.recordSent(job.id, 0, 'original', Date.now());
        expect(history(store, binding.id)).toEqual([['original', undefined]]);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it('waits silently at 24h; only fresh, nonduplicate messages from the original owner reactivate once', async () => {
  const store = openStore(':memory:');
  const binding = setup(store);
  const b = bridge(store, 'saved');
  await b.receive(message('old', Date.now() - day));
  expect(b.requests).toEqual([]);
  expect(history(store, binding.id)).toEqual([['saved', 'waiting']]);
  await b.receive(message('old'));
  await expect(b.receive(message('intruder', Date.now(), 'other'))).rejects.toThrow();
  expect(b.requests).toEqual([]);
  await b.receive(message('new'));
  await b.receive(message('new'));
  await b.receive(message('next'));
  expect(b.requests).toEqual([
    ['saved', 'secret-context-new'],
    ['new', 'secret-context-new'],
    ['next', 'secret-context-next'],
  ]);
  expect(b.execute).toHaveBeenCalledTimes(3);
  store.close();
});

it('crosses the window mid-answer and sends only remaining Unicode fragments', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const store = openStore(':memory:');
  const binding = setup(store);
  const b = bridge(store, first + second + 'tail', t => {
    if (t === first) vi.setSystemTime(Date.now() + day);
  });
  await b.receive(message('old'));
  expect(history(store, binding.id)).toEqual([
    [first, 'submitted'],
    [second, 'waiting'],
    ['tail', 'waiting'],
  ]);
  await b.receive(message('new'));
  expect(b.requests.map(r => r[0])).toEqual([first, second, 'tail', 'new']);
  store.close();
});

it('skips a timed-out fragment and still executes the new message when catch-up also fails', async () => {
  const store = openStore(':memory:');
  const binding = setup(store);
  const b = bridge(store, first + second + 'tail', t => {
    if (t === second || t === 'tail') throw new Error('timeout');
  });
  await b.receive(message('old'));
  await b.receive(message('new'));
  await b.receive(message('next'));
  expect(b.requests.map(r => r[0])).toEqual([first, second, 'tail', 'new', 'next']);
  expect(history(store, binding.id).map(x => x[1])).toEqual([
    'submitted',
    'unknown',
    'unknown',
    'submitted',
    'submitted',
  ]);
  expect(store.deliveryStatus('r', 'old')).toBe('uncertain');
  store.close();
});

it.each(['unbind', 'expire'])('discards stale catch-up on %s', async action => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const store = openStore(':memory:');
  setup(store);
  const b = bridge(store, 'saved');
  await b.receive(message('old', Date.now() - day));
  if (action === 'unbind') {
    store.unbindSession('r');
    store.bindSession('r', session, 'mode');
  } else vi.setSystemTime(Date.now() + 90 * day);
  await b.receive(message('new'));
  expect(b.requests.map(r => r[0])).toEqual(['new']);
  store.purgeExpiredMessages(Date.now());
  expect(store.deliveryStatus('r', 'old')).toBe(
    action === 'unbind' ? 'binding_changed' : 'expired',
  );
  store.close();
});

it('after a crash, retains submitted and unknown parts, encrypts credentials, and resumes only unclaimed parts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reply-'));
  const path = join(dir, 'bridge.sqlite');
  let store = openStore(path);
  try {
    const binding = setup(store);
    store.accept(message('old'));
    store.cursors.write('r', 'secret-cursor');
    const id = store.pendingFor(workerKey(session))!.id;
    store.saveResult(id, { status: 'completed', text: first + second + 'tail' });
    const job = store.pendingFor(workerKey(session))!;
    store.beginReply(id);
    const part = store.windowed.claim(job)!;
    store.windowed.submitted(part.id);
    expect(store.windowed.claim(job)?.text).toBe(second);
    store.close();
    const bytes = readFileSync(path);
    store = openStore(path);
    expect(bytes.includes('secret-context')).toBe(false);
    expect(bytes.includes('secret-cursor')).toBe(false);
    expect(store.cursors.read('r')).toBe('secret-cursor');
    store.recoverInterrupted();
    expect(history(store, binding.id)).toEqual([
      [first, 'submitted'],
      [second, 'unknown'],
      ['tail', 'waiting'],
    ]);
    const b = bridge(store, 'never run');
    await b.receive(message('old'));
    expect(b.requests).toEqual([]);
    await b.receive(message('new'));
    expect(b.requests.map(r => r[0])).toEqual(['tail', 'new']);
    expect(b.execute).toHaveBeenCalledTimes(1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
