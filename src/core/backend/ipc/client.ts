import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import { createInterface } from 'node:readline';
import type { Socket } from 'node:net';
import { controlRequest, responses, type Request, type Response } from '../../commands.js';

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
const hostPlatform = process.platform;
export function installationGuard(root: string) {
  const location = process.platform === 'win32' ? root.toLowerCase() : root;
  const hash = createHash('sha256').update(location).digest('hex').slice(0, 20);
  return join(dirname(root), '.session-to-bot-update-lock-' + hash);
}
export function executableGuard(executable: string) {
  if (!/^SessionToBot(?:\.exe)?$/i.test(basename(executable))) return;
  const root =
    process.platform === 'darwin' ? dirname(dirname(dirname(executable))) : dirname(executable);
  return installationGuard(root);
}

export function controlPaths(
  directory = process.env.SESSION_TO_BOT_HOME || join(homedir(), '.session-to-bot'),
) {
  directory = resolve(directory);
  const identity =
    (hostPlatform === 'win32' ? directory.toLowerCase() : directory) +
    ':' +
    (process.getuid?.() ?? '');
  const hash = createHash('sha256').update(identity).digest('hex').slice(0, 24);
  const socket =
    hostPlatform === 'win32'
      ? '\\\\.\\pipe\\session-to-bot-' + hash
      : join(directory, 'control.sock');
  // Unix sockets have a short pathname limit on macOS.
  const address =
    hostPlatform !== 'win32' && Buffer.byteLength(socket) >= 100
      ? join(hostPlatform === 'darwin' ? '/tmp' : tmpdir(), 'stb-' + hash, 'control.sock')
      : socket;
  const home = directory;
  return {
    directory: home,
    socket: address,
    socketDirectory: dirname(address),
    keyFile: join(home, 'control.key'),
    updateGuard: join(home, 'upgrade.lock'),
  };
}

export type ControlPaths = ReturnType<typeof controlPaths>;
export const errorResponse = (code: string, message: string): Response => ({
  ok: false,
  code,
  message,
});
export const proof = (key: string, role: 'server' | 'client', nonce: string) =>
  createHmac('sha256', key)
    .update(role + ':' + nonce)
    .digest('hex');
export const noncePattern = /^[0-9a-f]{64}$/;

export function validProof(expected: string, actual: unknown) {
  return (
    typeof actual === 'string' &&
    noncePattern.test(actual) &&
    timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'))
  );
}

export function frames(socket: Socket) {
  const input = createInterface({ input: socket, crlfDelay: Infinity });
  let size = 0;
  socket.on('data', data => {
    size += data.length;
    if (size > 4 * 1024 * 1024) socket.destroy();
  });
  const iterator = input[Symbol.asyncIterator]();
  return async () => {
    const { value, done } = await iterator.next();
    if (done) throw new Error('Control connection closed');
    const data: unknown = JSON.parse(value);
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new Error('Invalid control message');
    return data as Record<string, unknown>;
  };
}

import { randomBytes } from 'node:crypto';
const absent = errorResponse('unavailable', '桥接后台未启动');
export async function exchange(
  request: Request,
  paths: ControlPaths = controlPaths(),
): Promise<Response> {
  let submitted = false;
  let key: string;
  try {
    key = await readFile(paths.keyFile, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return absent;
    return errorResponse('unauthorized', '无法读取本机控制凭据');
  }
  if (!noncePattern.test(key)) return errorResponse('unauthorized', '本机控制凭据无效');
  const socket = createConnection(paths.socket);
  let socketError: NodeJS.ErrnoException | undefined;
  socket.on('error', error => {
    socketError = error;
  });
  socket.setTimeout(3_000, () => socket.destroy());
  const read = frames(socket);
  const nonce = randomBytes(32).toString('hex');
  try {
    socket.write(JSON.stringify({ nonce }) + '\n');
    const { challenge, proof: hello } = await read();
    if (
      typeof challenge !== 'string' ||
      !noncePattern.test(challenge) ||
      !validProof(proof(key, 'server', nonce), hello)
    ) {
      return errorResponse('unauthorized', '无法确认本机控制服务身份');
    }
    socket.setTimeout(90_000);
    submitted = true;
    socket.write(JSON.stringify({ proof: proof(key, 'client', challenge), request }) + '\n');
    const result = await read();
    return (
      responses[request.command]?.parse(result) ?? errorResponse('invalid_request', '命令无效')
    );
  } catch {
    if (
      !submitted &&
      socketError &&
      ['ENOENT', 'ECONNREFUSED', 'EPIPE'].includes(socketError.code ?? '')
    ) {
      return absent;
    }
    return errorResponse('control_failed', '本机控制服务连接中断');
  } finally {
    socket.destroy();
  }
}
const launches = new Map<string, Promise<void>>();
async function launch(paths: ControlPaths) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../main.js', import.meta.url))], {
    env: { ...process.env, SESSION_TO_BOT_HOME: paths.directory },
    windowsHide: true,
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', () => {});
  child.unref();
  for (let attempt = 0; attempt < 70; attempt++) {
    await delay(100);
    const status = await exchange({ command: 'status' }, paths);
    if (status.ok) return;
    if (status.code !== 'unavailable') break;
  }
  throw Error('启动失败');
}
export async function requestControl(
  request: Request,
  paths = controlPaths(),
  start = launch,
): Promise<Response> {
  const parsed = controlRequest.safeParse(request);
  if (!parsed.success) return errorResponse('invalid_request', '管理命令无效');
  const result = await exchange(parsed.data, paths);
  if (result !== absent) return result;
  if (request.command.startsWith('update.')) return absent;
  if (['stop', 'status', 'daemon.shutdown'].includes(request.command)) {
    const { version } = await import('../../../version.js');
    return { ok: true, data: { running: false, pid: null, version } };
  }
  try {
    const pending =
      launches.get(paths.socket) ?? start(paths).finally(() => launches.delete(paths.socket));
    launches.set(paths.socket, pending);
    await pending;
  } catch {
    return errorResponse(
      'unavailable',
      '后台未启动，请检查安装和配置文件 ' + join(paths.directory, '.session-to-bot.config.json'),
    );
  }
  return exchange(parsed.data, paths);
}
