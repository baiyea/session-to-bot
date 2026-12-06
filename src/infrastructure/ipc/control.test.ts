import { createConnection } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { controlPaths, startControlServer } from './control.js';
import { requestControl } from './control-client.js';
import { parseControlRequest } from './control-protocol.js';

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
