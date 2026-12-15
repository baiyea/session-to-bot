import { createConnection } from 'node:net';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as ipcServer from './control.js';
import { programGuard } from '../update/guard.js';
import { controlPaths, startControlServer } from './control.js';
import { requestControl } from './control-client.js';
import { parseControlRequest } from './control-protocol.js';
import { startDaemon } from '../../bootstrap/daemon.js';
import * as registry from '../../bootstrap/registry.js';
import type { ControlResponse } from '../../core/commands.js';
import { openStore } from '../sqlite/store.js';
import { joinNative, nativePath } from '../../lib/path.js';
import { version } from '../../version.js';
import { DatabaseSync } from 'node:sqlite';

it('keeps reauthorization scoped and only accepts bounded numeric PINs', () => {
  const request = { command: 'startProvisioning', channel: 'qr', key: null, robotId: 'r' };
  expect(parseControlRequest(request)).toMatchObject(request);
  expect(parseControlRequest({ ...request, newOnly: true })).toBeUndefined();
  expect(
    parseControlRequest({ ...request, key: { agent: 'codex', sessionId: 's' } }),
  ).toBeUndefined();
  const pin = { command: 'submitProvisioningPin', id: 'invitation', pin: '012345' };
  expect(parseControlRequest(pin)).toEqual(pin);
  for (const value of ['', 'x', 123456, '0'.repeat(13)])
    expect(parseControlRequest({ ...pin, pin: value })).toBeUndefined();
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

it('rejects removed execution commands even from older clients', () => {
  for (const mode of ['direct', 'project', 'desktop-queue']) {
    expect(
      parseControlRequest({
        command: 'setExecutionMode',
        robotId: 'robot',
        bindingId: 'binding',
        expectedRevision: 0,
        mode,
        acceptSharedContext: true,
      }),
    ).toBeUndefined();
  }
  expect(
    parseControlRequest({
      command: 'runProjectTurn',
      key: { agent: 'codex', sessionId: 'a' },
      text: 'hello',
    }),
  ).toBeUndefined();
});

it('preserves the binding confirmed by the unbind caller', () => {
  const request = { command: 'unbind', robotId: 'robot' };
  expect(parseControlRequest(request)).toEqual(request);
  expect(parseControlRequest({ ...request, bindingId: 'old-binding' })).toEqual({
    ...request,
    bindingId: 'old-binding',
  });
  expect(parseControlRequest({ ...request, bindingId: '' })).toBeUndefined();
});

it('validates workspace platforms and history cursors at the control boundary', () => {
  const key = { agent: 'codex', sessionId: 'existing' };
  const request = { command: 'listRobotMessages', key, before: { occurredAt: 100, id: 1 } };
  expect(parseControlRequest(request)).toEqual(request);
  expect(parseControlRequest({ ...request, key: { ...key, agent: '' } })).toBeUndefined();
  expect(parseControlRequest({ ...request, before: { occurredAt: 100, id: -1 } })).toBeUndefined();
  expect(parseControlRequest({ ...request, before: null })).toBeUndefined();
  expect(parseControlRequest({ command: 'listWorkspaceSessions', agent: 'claude' })).toEqual({
    command: 'listWorkspaceSessions',
    agent: 'claude',
  });
});

describe('local control', () => {
  it('concurrent_launch_uses_one_service and preserves management after stop', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'stb-test-'));
    const paths = controlPaths(directory);
    let state = 'running';
    const server = await startControlServer(async request => {
      if (request.command === 'stop') state = 'stopped';
      return { ok: true, data: { state, pid: process.pid } };
    }, paths);
    cleanup = async () => {
      await server.close();
      rmSync(directory, { recursive: true, force: true });
    };
    if (process.platform !== 'win32') {
      await expect(startControlServer(async () => ({ ok: true }), paths)).rejects.toMatchObject({
        code: 'EADDRINUSE',
      });
    }
    expect(await requestControl({ command: 'status' }, paths)).toEqual({
      ok: true,
      data: { state: 'running', pid: process.pid },
    });
    await requestControl({ command: 'stop' }, paths);
    expect(await requestControl({ command: 'status' }, paths)).toEqual({
      ok: true,
      data: { state: 'stopped', pid: process.pid },
    });
  });

  it('rejects_unauthenticated_ipc', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'stb-test-'));
    const paths = controlPaths(directory);
    let called = false;
    const server = await startControlServer(async () => {
      called = true;
      return { ok: true };
    }, paths);
    cleanup = async () => {
      await server.close();
      rmSync(directory, { recursive: true, force: true });
    };
    const response = await new Promise<string>((resolve, reject) => {
      const socket = createConnection(paths.socket);
      socket.on('error', reject);
      socket.on('data', chunk => resolve(String(chunk)));
      socket.on('connect', () => socket.write('{"request":{"command":"stop"}}\n'));
    });
    expect(JSON.parse(response)).toMatchObject({ code: 'unauthorized' });
    expect(called).toBe(false);
  });

  it('releases the local endpoint on shutdown', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'stb-test-'));
    const paths = controlPaths(directory);
    const server = await startControlServer(async () => ({ ok: true }), paths);
    cleanup = async () => {
      await server.close();
      rmSync(directory, { recursive: true, force: true });
    };
    await server.close();
    expect(await requestControl({ command: 'status' }, paths)).toMatchObject({
      ok: false,
      code: 'unavailable',
    });
  });
});
it('rejects legacy requests to replace a binding', () => {
  const binding = {
    robotId: 'robot',
    session: { agent: 'codex', sessionId: 'next' },
    replace: { id: 'old', executionRevision: 1 },
  };
  expect(parseControlRequest({ command: 'bind', binding })).toBeUndefined();
  expect(
    parseControlRequest({ command: 'bind', binding: { ...binding, replace: {} } }),
  ).toBeUndefined();
});

it('serves authenticated upgrade health only for the matching installation and lock token', async () => {
  const paths = controlPaths(mkdtempSync(join(tmpdir(), 'stb-test-')));
  const lock = joinNative(paths.directory, 'upgrade.lock');
  const database = joinNative(paths.directory, 'bridge.sqlite');
  const executable = realpathSync(process.execPath);
  const token = '1'.repeat(64);
  const stale = '2'.repeat(64);
  const request = (command: 'upgradeHealth' | 'shutdownUpgrade', supplied = token) =>
    requestControl({ command, token: supplied }, paths);
  const publishLock = (target: string, selected = token) =>
    writeFileSync(lock, JSON.stringify({ token: selected, executable: target }), { mode: 0o600 });
  cleanup = async () => {
    publishLock(executable);
    if (!(await request('shutdownUpgrade')).ok) {
      rmSync(lock, { force: true });
      await requestControl({ command: 'shutdown' }, paths);
    }
    await vi.waitFor(async () => {
      expect(await requestControl({ command: 'status' }, paths)).toMatchObject({
        code: 'unavailable',
      });
    });
    rmSync(paths.directory, { recursive: true, force: true });
  };
  publishLock(join(paths.directory, 'another-installation'));
  await expect(startDaemon(paths, token)).rejects.toThrow();
  publishLock(executable);
  await expect(startDaemon(paths, stale)).rejects.toThrow();
  await expect(startDaemon(paths)).rejects.toThrow();

  const store = openStore(database);
  store.addRobot({ id: 'r', name: 'Saved', channelId: 'dingtalk' }, 'account', {
    appSecret: 'fixture',
  });
  store.bindSession(
    'r',
    { agent: 'codex', sessionId: 'original', cwd: process.cwd() },
    'desktop-queue',
  );
  store.accept({
    chat: { robotId: 'r', chatId: 'owner' },
    chatName: '单聊',
    senderId: 'owner',
    senderName: '本人',
    messageId: 'already-sending',
    text: 'already-sending',
    replyTarget: { type: 'direct', id: 'owner' },
  });
  const delivery = store.pendingFor(JSON.stringify(['codex', 'original']))!;
  store.beginExecution(delivery.id, 'fixture', {});
  store.saveResult(delivery.id, { status: 'completed', text: 'result' });
  store.beginReply(delivery.id);
  store.close();

  const expire = new DatabaseSync(database);
  expire.exec('UPDATE robot_messages SET occurred_at = 1');
  expire.close();

  await startDaemon(paths, token);
  expect(await request('upgradeHealth')).toMatchObject({
    ok: true,
    data: { phase: 'standby', pid: process.pid, executable, version, protocolVersion: 1 },
  });
  expect(await request('upgradeHealth', stale)).toMatchObject({
    ok: false,
    code: 'upgrade_unauthorized',
  });
  publishLock(executable, stale);
  expect(await request('upgradeHealth', stale)).toMatchObject({
    ok: false,
    code: 'upgrade_unauthorized',
  });
  publishLock(executable);
  const blocked = await Promise.all([
    requestControl({ command: 'start' }, paths),
    requestControl({ command: 'openWeb' }, paths),
    requestControl({ command: 'unbind', robotId: 'r' }, paths),
    requestControl({ command: 'shutdown' }, paths),
  ]);
  for (const response of blocked)
    expect(response).toMatchObject({ ok: false, code: 'maintenance' });
  const readback = new DatabaseSync(database, { readOnly: true });
  try {
    const deliveryState = () =>
      readback.prepare('SELECT status FROM deliveries WHERE message_id = ?').get('already-sending')
        ?.status;
    const history = () => readback.prepare('SELECT occurred_at FROM robot_messages').all();
    expect(deliveryState()).toBe('sending');
    expect(history()).toEqual([{ occurred_at: 1 }]);
    expect(readback.prepare('SELECT session_id FROM session_bindings').get()).toEqual({
      session_id: 'original',
    });

    const resume = { command: 'resumeUpgrade', token, wasRunning: false } as const;
    expect(await requestControl(resume, paths)).toMatchObject({ ok: true });
    expect(await requestControl(resume, paths)).toMatchObject({ ok: true });
    expect(await requestControl({ command: 'status' }, paths)).toMatchObject({
      ok: true,
      data: { state: 'stopped', maintenance: false },
    });
    expect(deliveryState()).toBe('uncertain');
    expect(history()).toEqual([]);
  } finally {
    readback.close();
  }
});

it.each([false, true])(
  'reports resume completion through health without holding the IPC request (failure=%s)',
  async fails => {
    const paths = controlPaths(mkdtempSync(join(tmpdir(), 'stb-test-')));
    const lock = joinNative(paths.directory, 'upgrade.lock');
    const token = '5'.repeat(64);
    writeFileSync(lock, JSON.stringify({ token, executable: realpathSync(process.execPath) }), {
      mode: 0o600,
    });
    const pending = Promise.withResolvers<ControlResponse>();
    const assemble = registry.assemble;
    let starts = 0;
    const spy = vi.spyOn(registry, 'assemble').mockImplementation(options => {
      const runtime = assemble(options);
      const handle = runtime.handle;
      runtime.handle = request => {
        if (request.command !== 'start') return handle(request);
        starts++;
        return pending.promise;
      };
      return runtime;
    });
    const request = { command: 'resumeUpgrade', token, wasRunning: true } as const;
    const health = () => requestControl({ command: 'upgradeHealth', token }, paths);
    cleanup = async () => {
      spy.mockRestore();
      if (!(await requestControl({ command: 'shutdownUpgrade', token }, paths)).ok) {
        rmSync(lock, { force: true });
        await requestControl({ command: 'shutdown' }, paths);
      }
      await vi.waitFor(async () => {
        expect(await requestControl({ command: 'status' }, paths)).toMatchObject({
          code: 'unavailable',
        });
      });
      rmSync(paths.directory, { recursive: true, force: true });
    };
    await startDaemon(paths, token);
    const resume = requestControl(request, paths);
    try {
      await vi.waitFor(() => expect(starts).toBe(1));
      expect(await health()).toMatchObject({
        ok: true,
        data: { phase: 'resuming', pid: process.pid },
      });
      expect(await resume).toMatchObject({ ok: true });
      expect(await requestControl(request, paths)).toMatchObject({ ok: true });
      expect(starts).toBe(1);
    } finally {
      pending.resolve(
        fails ? { ok: false, code: 'fixture', message: '无法启动桥接' } : { ok: true },
      );
      await resume;
    }
    if (fails) {
      expect(await health()).toMatchObject({
        ok: true,
        data: { phase: 'standby', resumeError: '无法启动桥接' },
      });
      expect(await requestControl(request, paths)).toMatchObject({ ok: false, code: 'fixture' });
    } else {
      expect(await health()).toMatchObject({ ok: true, data: { phase: 'running' } });
      expect(await requestControl(request, paths)).toMatchObject({ ok: true });
    }
    expect(starts).toBe(1);
  },
);

it('checks encrypted credentials during candidate startup even before connecting a robot', async () => {
  const paths = controlPaths(mkdtempSync(join(tmpdir(), 'stb-test-')));
  cleanup = async () => rmSync(paths.directory, { recursive: true, force: true });
  const database = joinNative(paths.directory, 'bridge.sqlite');
  const lock = joinNative(paths.directory, 'upgrade.lock');
  const token = '3'.repeat(64);
  writeFileSync(lock, JSON.stringify({ token, executable: realpathSync(process.execPath) }), {
    mode: 0o600,
  });
  const store = openStore(database);
  store.addRobot({ id: 'r', name: 'Saved', channelId: 'dingtalk' }, 'account', {
    appSecret: 'fixture',
  });
  store.close();
  writeFileSync(joinNative(paths.directory, 'credentials.key'), Buffer.alloc(32));
  await expect(startDaemon(paths, token)).rejects.toThrow();
  expect(await requestControl({ command: 'upgradeHealth', token }, paths)).toMatchObject({
    code: 'unavailable',
  });
});

it('lets only the matching installer pause and resume an existing running daemon', async () => {
  const paths = controlPaths(mkdtempSync(join(tmpdir(), 'stb-test-')));
  const executable = realpathSync(process.execPath);
  const lock = joinNative(paths.directory, 'upgrade.lock');
  const token = '4'.repeat(64);
  await startDaemon(paths);
  cleanup = async () => {
    await requestControl({ command: 'resumeUpgrade', token, wasRunning: true }, paths);
    rmSync(lock, { force: true });
    await requestControl({ command: 'shutdown' }, paths);
    await vi.waitFor(async () => {
      expect(await requestControl({ command: 'status' }, paths)).toMatchObject({
        code: 'unavailable',
      });
    });
    rmSync(paths.directory, { recursive: true, force: true });
  };

  expect(await requestControl({ command: 'start' }, paths)).toMatchObject({ ok: true });
  const pause = { command: 'pauseUpgrade', token } as const;
  const health = { command: 'upgradeHealth', token } as const;
  const publishLock = (target: string) =>
    writeFileSync(lock, JSON.stringify({ token, executable: target }), { mode: 0o600 });
  publishLock(join(paths.directory, 'another-installation'));
  expect(await requestControl(pause, paths)).toMatchObject({ code: 'upgrade_unauthorized' });
  publishLock(executable);

  expect(await requestControl({ command: 'shutdown' }, paths)).toMatchObject({
    code: 'maintenance',
  });
  expect(await requestControl(health, paths)).toMatchObject({
    ok: true,
    data: { phase: 'running', wasRunning: true },
  });
  for (let attempt = 0; attempt < 2; attempt++)
    expect(await requestControl(pause, paths)).toMatchObject({
      ok: true,
      data: { wasRunning: true },
    });
  expect(await requestControl(health, paths)).toMatchObject({
    ok: true,
    data: { phase: 'paused', wasRunning: true },
  });
  expect(
    await requestControl({ command: 'resumeUpgrade', token, wasRunning: false }, paths),
  ).toMatchObject({ ok: true });
  expect(await requestControl({ command: 'status' }, paths)).toMatchObject({
    ok: true,
    data: { state: 'running', maintenance: false },
  });
});

it('blocks a second profile on the same installation during a package switch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stb-program-'));
  const root = joinNative(nativePath(dir), process.platform === 'darwin' ? 'Test.app' : 'Windows');
  const executable =
    process.platform === 'darwin'
      ? joinNative(root, 'Contents', 'MacOS', 'SessionToBot')
      : joinNative(root, 'SessionToBot.exe');
  const spy = vi.spyOn(ipcServer, 'controlExecutable').mockResolvedValue(executable);
  try {
    writeFileSync(programGuard(root), JSON.stringify({ token: 'c'.repeat(64), executable }), {
      mode: 0o600,
    });
    await expect(startDaemon(controlPaths(join(dir, 'other-profile')))).rejects.toThrow(
      '该安装正在更新',
    );
  } finally {
    spy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
