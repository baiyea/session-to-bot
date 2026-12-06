import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { nativePath } from '../../lib/path.js';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { createDispatcher } from '../../application/dispatcher.js';
import { requestControl } from '../ipc/control-client.js';
import { controlPaths } from '../ipc/control-protocol.js';
import type { LegacyChatBinding, InboundMessage, SessionRef } from '../../core/models.js';
import { startDaemon } from '../../bootstrap/daemon.js';
import { openStore } from './store.js';

const session: SessionRef = { agent: 'codex', sessionId: 'work', cwd: '/work' };
const otherSession = { ...session, sessionId: 'other' };
const direct: LegacyChatBinding = {
  chat: { robotId: 'robot', chatId: 'direct' },
  session,
  allowedSenderIds: ['owner'],
  revision: 'old-direct',
};
const group: LegacyChatBinding = {
  ...direct,
  chat: { robotId: 'robot', chatId: 'group' },
  allowedSenderIds: ['member'],
  revision: 'old-group',
};
const directories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function incoming(messageId: string, senderId = 'owner'): InboundMessage {
  return {
    chat: direct.chat,
    chatName: 'Direct',
    senderId,
    senderName: 'Owner',
    messageId,
    text: messageId,
    replyTarget: { type: 'direct', id: senderId },
  };
}

it('persists execution revision and retains a late queue receipt for withdrawal without replay', () => {
  const store = openStore(':memory:');
  try {
    const binding = store.bindSession('robot', session, 'desktop-queue');
    expect(binding).toMatchObject({ executionMode: 'desktop-queue', executionRevision: 0 });
    store.accept(incoming('owned'));
    const { id } = store.pendingFor(JSON.stringify([session.agent, session.sessionId]))!;
    expect(
      store.beginExecution(id, 'client', {
        version: 1,
        clientUserMessageId: 'client',
        observeUntil: Date.now() + 5000,
      }),
    ).toBe(true);
    store.recoverInterrupted();
    expect(store.pendingFor(JSON.stringify([session.agent, session.sessionId]))).toMatchObject({
      attemptId: 'client',
      status: 'executing',
    });
    store.unbindSession('robot', binding.id);
    store.checkpoint(id, 'client', { queueItemId: 'queue' });
    expect(store.pendingFor(JSON.stringify([session.agent, session.sessionId]))).toMatchObject({
      checkpoint: { queueItemId: 'queue' },
      status: 'cancelling',
    });
    expect(store.beginReply(id)).toBe(false);
    expect(store.isCurrentBinding(binding)).toBe(false);
  } finally {
    store.close();
  }
});

it('routes the first direct and group messages as soon as the robot is bound', () => {
  const store = openStore(':memory:');
  try {
    const binding = store.provisionRobot(
      { channelId: 'dingtalk', ...{ id: 'robot', name: 'QR bot' } },
      'app',
      session,
      'desktop-queue',
    );
    expect(store.listChats()).toEqual([]);
    store.accept(incoming('first-direct', 'visitor'));
    store.accept({
      ...incoming('first-group', 'member'),
      chat: group.chat,
      replyTarget: { type: 'group', id: group.chat.chatId },
    });
    store.accept(incoming('first-direct', 'visitor'));

    expect(store.deliveryStatus('robot', 'first-direct')).toBe('pending');
    expect(store.deliveryStatus('robot', 'first-group')).toBe('pending');
    expect(store.listRobotMessages(binding.id).items.map(item => item.text)).toEqual([
      'first-group',
      'first-direct',
    ]);
    expect(
      store.isCurrentBinding(
        store.pendingFor(JSON.stringify([session.agent, session.sessionId]))!.binding,
      ),
    ).toBe(true);
  } finally {
    store.close();
  }
});

it('expires messages at the exact 90-day boundary and purges queued payloads', () => {
  const store = openStore(':memory:');
  const received = Date.UTC(2026, 4, 1);
  const now = vi.spyOn(Date, 'now').mockReturnValue(received);
  try {
    store.bindSession(direct.chat.robotId, session, 'desktop-queue');
    const id = store.getSessionBinding(session)!.id;
    store.accept(incoming('expires'));
    now.mockReturnValue(received + 1);
    store.accept(incoming('retained'));
    now.mockReturnValue(received + 7_776_000_000);
    expect(store.listRobotMessages(id).items.map(item => item.text)).toEqual(['retained']);
    store.purgeExpiredMessages(Date.now());
    expect(store.deliveryStatus('robot', 'expires')).toBe('expired');
    expect(store.pendingFor(JSON.stringify(['codex', 'work']))?.message.text).toBe('retained');
    now.mockReturnValue(received);
    expect(store.listRobotMessages(id).items.map(item => item.text)).toEqual(['retained']);
  } finally {
    store.close();
  }
});

it('keeps records from a previous binding out of the new binding', () => {
  const store = openStore(':memory:');
  try {
    store.bindSession(direct.chat.robotId, session, 'desktop-queue');
    store.accept(incoming('old'));
    store.unbindSession(direct.chat.robotId);
    store.bindSession(direct.chat.robotId, session, 'desktop-queue');
    store.accept(incoming('new'));
    expect(
      store.listRobotMessages(store.getSessionBinding(session)!.id).items.map(item => item.text),
    ).toEqual(['new']);
  } finally {
    store.close();
  }
});

function legacyDatabase(bindings: LegacyChatBinding[]) {
  const directory = mkdtempSync(join(tmpdir(), 'stb-legacy-'));
  directories.push(directory);
  const path = nativePath(join(directory, 'bridge.sqlite'));
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE bindings (robot_id TEXT, chat_id TEXT, payload TEXT, PRIMARY KEY (robot_id, chat_id));
    CREATE TABLE deliveries (
      id INTEGER PRIMARY KEY, robot_id TEXT, message_id TEXT, session_id TEXT,
      status TEXT, message TEXT, binding TEXT, updated_at INTEGER,
      UNIQUE (robot_id, message_id)
    );
  `);
  for (const binding of bindings) {
    db.prepare('INSERT INTO bindings VALUES (?, ?, ?)').run(
      binding.chat.robotId,
      binding.chat.chatId,
      JSON.stringify(binding),
    );
  }
  return { path, db };
}

it('migrates two authorized chats into the same session binding', () => {
  const { path, db } = legacyDatabase([direct, group]);
  db.close();
  const store = openStore(path);
  try {
    const binding = store.getSessionBinding(session);
    expect(binding).toMatchObject({ robotId: 'robot', session });
    expect(store.getRobotBinding('robot')).toEqual(binding);
    store.accept(incoming('first-after-upgrade', 'another'));
    expect(store.deliveryStatus('robot', 'first-after-upgrade')).toBe('pending');
    store.unbindSession(direct.chat.robotId);
    expect(store.getSessionBinding(session)).toBeUndefined();
    expect(store.isCurrentBinding(direct)).toBe(false);
  } finally {
    store.close();
  }
});

it('preserves one-to-one binding and invalidates previous deliveries after unbind', () => {
  const store = openStore(':memory:');
  try {
    const binding = store.bindSession('robot', session, 'desktop-queue');
    expect(store.bindSession('robot', session, 'desktop-queue')).toEqual(binding);
    expect(() => store.bindSession('robot', otherSession, 'desktop-queue')).toThrow(/robot.*work/);
    expect(() => store.bindSession('another', session, 'desktop-queue')).toThrow(/robot.*work/);
    store.accept(incoming('before-unbind'));
    const queued = store.pendingFor(JSON.stringify([session.agent, session.sessionId]))!;
    store.unbindSession('robot');
    store.accept(incoming('after-unbind'));
    expect(store.deliveryStatus('robot', 'after-unbind')).toBe('ignored');
    expect(store.bindSession('robot', session, 'desktop-queue').id).not.toBe(binding.id);
    expect(store.isCurrentBinding(queued.binding)).toBe(false);
  } finally {
    store.close();
  }
});

it('keeps the legacy schema and routes intact when migration encounters a conflict', () => {
  const { path, db } = legacyDatabase([direct, { ...group, session: otherSession }]);
  const before = db.prepare('SELECT * FROM bindings ORDER BY chat_id').all();
  try {
    expect(() => openStore(path)).toThrow(/robot.*work.*other|robot.*other.*work/);
    expect(db.prepare('SELECT * FROM bindings ORDER BY chat_id').all()).toEqual(before);
    expect(
      db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all(),
    ).toEqual([{ name: 'bindings' }, { name: 'deliveries' }]);
  } finally {
    db.close();
  }
});

it('reports all legacy binding conflicts through the daemon control endpoint', async () => {
  const { path, db } = legacyDatabase([
    direct,
    { ...group, session: otherSession },
    { ...direct, chat: { robotId: 'third', chatId: 'third' } },
  ]);
  const paths = controlPaths(dirname(path));
  db.close();
  await startDaemon(paths);
  try {
    const result = await requestControl({ command: 'status' }, paths);
    expect(result).toMatchObject({ ok: false, code: 'binding_conflict' });
    if (!result.ok) {
      expect(result.message).toContain('codex/other');
      expect(result.message).toContain('third');
    }
  } finally {
    await requestControl({ command: 'shutdown' }, paths);
    await vi.waitFor(async () => {
      expect(await requestControl({ command: 'status' }, paths)).toMatchObject({
        ok: false,
        code: 'unavailable',
      });
    });
  }
});

it('holds legacy jobs without an execution mode and never grants desktop access', async () => {
  const { path, db } = legacyDatabase([group]);
  const message: InboundMessage = {
    chat: group.chat,
    chatName: 'Group',
    senderId: 'member',
    senderName: 'Member',
    messageId: 'queued',
    text: 'queued',
    replyTarget: { type: 'group', id: 'group' },
  };
  db.prepare('INSERT INTO deliveries VALUES (1, ?, ?, ?, ?, ?, ?, ?)').run(
    'robot',
    'queued',
    'work',
    'pending',
    JSON.stringify(message),
    JSON.stringify(group),
    Date.now(),
  );
  db.close();
  const store = openStore(path);
  const sendText = vi.fn(async () => {});
  const bridge = createDispatcher({
    store,
    sendText,
    agents: new Map(),
  });
  try {
    bridge.start();
    await bridge.idle();
    expect(sendText).not.toHaveBeenCalled();
    expect(store.deliveryStatus('robot', 'queued')).toBe('held');
  } finally {
    await bridge.stop();
    store.close();
  }
});
it('requires explicit unbinding and isolates history when binding again', () => {
  const store = openStore(':memory:');
  try {
    const original = store.bindSession('robot', session, 'desktop-queue');
    expect(original.executionMode).toBe('desktop-queue');
    store.accept(incoming('previous'));
    expect(() => store.bindSession('robot', otherSession, 'desktop-queue')).toThrow();
    expect(store.getRobotBinding('robot')).toEqual(original);
    store.unbindSession('robot', original.id);
    const next = store.bindSession('robot', otherSession, 'desktop-queue');
    expect(next.id).not.toBe(original.id);
    expect(next.executionMode).toBe('desktop-queue');
    expect(store.listRobotMessages(next.id).items).toEqual([]);
  } finally {
    store.close();
  }
});

it('retains the original QR directory across a restart and rejects positional writes from obsolete clients', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stb-qr-'));
  directories.push(dir);
  const path = nativePath(join(dir, 'bridge.sqlite'));
  const legacy = new DatabaseSync(path);
  legacy.exec(`CREATE TABLE pending_registrations (
    id TEXT PRIMARY KEY, agent TEXT NOT NULL, session_id TEXT NOT NULL, UNIQUE(agent, session_id)
  ); INSERT INTO pending_registrations VALUES ('old', 'codex', 'old-session')`);
  let store = openStore(path);
  try {
    expect(store.registrationCwd('old') ?? null).toBeNull();
    expect(() =>
      legacy.exec("INSERT INTO pending_registrations VALUES ('next', 'codex', 'another-session')"),
    ).toThrow();
    const id = store.reserveRegistration(session, 'dingtalk', false);
    store.setRegistrationCwd(id, session.cwd);
    store.close();
    store = openStore(path);
    expect(store.registrationCwd(id)).toBe(session.cwd);
    store.provisionRobot(
      { channelId: 'dingtalk', ...{ id, name: '助手' } },
      'app',
      session,
      'desktop-queue',
    );
    expect(store.registrationCwd(id)).toBeUndefined();
  } finally {
    store.close();
    legacy.close();
  }
});
