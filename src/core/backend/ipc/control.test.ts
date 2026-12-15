import { startDaemon } from '../main.js';
import { expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { startControlServer } from './server.js';
import { controlPaths, requestControl, exchange } from './client.js';
const paths = () => controlPaths(mkdtempSync(join(tmpdir(), 'stb-ipc-')));
it('rejects unauthenticated and malformed inputs before dispatch', async () => {
  const p = paths(),
    handler = vi.fn();
  const server = await startControlServer(handler, p);
  try {
    const response = await new Promise((ok, fail) => {
      const socket = createConnection(p.socket);
      socket
        .on('error', fail)
        .on('connect', () => socket.write('{}\n'))
        .on('data', chunk => ok(JSON.parse(String(chunk))));
    });
    expect(response).toMatchObject({ code: 'unauthorized' });
    expect(await exchange({ command: 'channel.bind' }, p)).toMatchObject({
      code: 'invalid_request',
    });
    expect(await exchange({ command: 'unknown' }, p)).toMatchObject({ code: 'invalid_request' });
    expect(handler).not.toHaveBeenCalled();
  } finally {
    await server.close();
  }
});
it('never retries a submitted write on application unavailability', async () => {
  const p = paths();
  const handler = vi.fn(async () => ({
    ok: false,
    code: 'unavailable',
    message: 'already submitted',
  }));
  const server = await startControlServer(handler, p);
  try {
    expect((await requestControl({ command: 'start' }, p)).ok).toBe(false);
    expect(handler).toHaveBeenCalledOnce();
  } finally {
    await server.close();
  }
});
it('uses one management process on concurrent cold launch and never starts it for status', async () => {
  const p = paths();
  const launch = vi.fn(async paths => {
    await startDaemon(paths);
  });
  const status = () => requestControl({ command: 'status' }, p);
  for (const command of ['status', 'stop', 'daemon.shutdown'])
    expect(await requestControl({ command }, p)).toMatchObject({
      ok: true,
      data: { running: false, pid: null },
    });
  try {
    const results = await Promise.all(
      ['agents.list', 'channel.list', 'channel.robot.list'].map(command =>
        requestControl({ command }, p, launch),
      ),
    );
    expect(results.every(r => r.ok)).toBe(true);
    expect(launch).toHaveBeenCalledOnce();
    const first = await status();
    expect(first).toMatchObject({ ok: true, data: { running: false, pid: expect.any(Number) } });
    expect(await requestControl({ command: 'start' }, p)).toMatchObject({
      data: { running: true, pid: first.data.pid },
    });
    expect(await requestControl({ command: 'stop' }, p)).toEqual(first);
  } finally {
    await requestControl({ command: 'daemon.shutdown' }, p);
  }
}, 20000);
import { createServer } from 'node:net';
import { writeFileSync } from 'node:fs';
import { proof, frames } from './client.js';
it('never relaunches or retries after a write drops mid-flight', async () => {
  const p = paths(),
    key = '1'.repeat(64),
    challenge = '2'.repeat(64),
    launch = vi.fn();
  writeFileSync(p.keyFile, key);
  let count = 0;
  const server = createServer(async socket => {
    const read = frames(socket);
    const { nonce } = await read();
    socket.write(JSON.stringify({ challenge, proof: proof(key, 'server', nonce) }) + '\n');
    await read();
    count++;
    socket.destroy();
  });
  await new Promise(resolve => server.listen(p.socket, resolve));
  try {
    expect(await requestControl({ command: 'start' }, p, launch)).toMatchObject({ ok: false });
    expect(count).toBe(1);
    expect(launch).not.toHaveBeenCalled();
  } finally {
    server.close();
  }
});
