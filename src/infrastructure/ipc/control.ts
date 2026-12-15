import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpath,
  rmSync,
  unlinkSync,
  writeFileSync,
} from '../../lib/fs.js';
import { nativePath, type NativePath } from '../../lib/path.js';
import { createConnection, createServer, type Server } from 'node:net';
import {
  controlPaths,
  errorResponse,
  frames,
  noncePattern,
  parseControlRequest,
  proof,
  validProof,
  type ControlHandler,
  type ControlPaths,
} from './control-protocol.js';

export { controlPaths };
export const controlExecutable = () => realpath(nativePath(process.execPath));
const errno = (error: unknown) => (error as NodeJS.ErrnoException).code;

function privateDirectory(directory: NativePath) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (
    !stat.isDirectory() ||
    (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
  ) {
    throw new Error('应用数据目录必须仅对当前用户开放');
  }
}

function ensureKey(path: NativePath) {
  const existing = () => readFileSync(path, 'utf8');
  try {
    return existing();
  } catch (error) {
    if (errno(error) !== 'ENOENT') throw error;
  }
  const temp = nativePath(path + '.' + randomBytes(8).toString('hex'));
  const key = randomBytes(32).toString('hex');
  writeFileSync(temp, key, { flag: 'wx', mode: 0o600 });
  try {
    linkSync(temp, path);
    return key;
  } catch (error) {
    if (errno(error) !== 'EEXIST') throw error;
    return existing();
  } finally {
    unlinkSync(temp);
  }
}

function listen(server: Server, path: string) {
  return new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => reject(error);
    server.once('error', fail);
    server.listen(path, () => {
      server.off('error', fail);
      resolve();
    });
  });
}

async function replaceStaleSocket(server: Server, path: NativePath, originalError: unknown) {
  const guard = nativePath(path + '.lock');
  try {
    mkdirSync(guard, { mode: 0o700 });
  } catch {
    throw originalError;
  }
  try {
    const active = await new Promise<boolean>((resolve, reject) => {
      const socket = createConnection(path);
      socket.on('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.on('error', error =>
        ['ENOENT', 'ECONNREFUSED'].includes(errno(error) ?? '') ? resolve(false) : reject(error),
      );
      socket.setTimeout(1_000, () => {
        socket.destroy();
        resolve(true);
      });
    });
    if (active) throw originalError;
    try {
      if (!lstatSync(path).isSocket()) throw originalError;
      unlinkSync(path);
    } catch (error) {
      if (errno(error) !== 'ENOENT') throw error;
    }
    await listen(server, path);
  } finally {
    rmSync(guard, { recursive: true, force: true });
  }
}

export async function startControlServer(
  handler: ControlHandler,
  paths: ControlPaths = controlPaths(),
) {
  privateDirectory(paths.directory);
  if (process.platform !== 'win32') privateDirectory(nativePath(paths.socketDirectory));
  const key = ensureKey(paths.keyFile);
  const server = createServer(socket => {
    socket.on('error', () => {});
    socket.setTimeout(3_000, () => socket.destroy());
    const read = frames(socket);
    const end = (data: object) => socket.end(JSON.stringify(data) + '\n');
    void (async () => {
      const { nonce } = await read();
      if (typeof nonce !== 'string' || !noncePattern.test(nonce))
        return end(errorResponse('unauthorized', '本机控制鉴权失败'));
      const challenge = randomBytes(32).toString('hex');
      socket.write(JSON.stringify({ challenge, proof: proof(key, 'server', nonce) }) + '\n');
      const { request, proof: response } = await read();
      if (!validProof(proof(key, 'client', challenge), response))
        return end(errorResponse('unauthorized', '本机控制鉴权失败'));
      const command = parseControlRequest(request);
      if (!command) return end(errorResponse('invalid_request', '管理命令无效'));
      socket.setTimeout(90_000);
      end(await handler(command));
    })().catch(() => {
      if (!socket.destroyed) end(errorResponse('control_failed', '本机管理操作失败'));
    });
  });
  try {
    await listen(server, paths.socket);
  } catch (error) {
    if (process.platform === 'win32' || errno(error) !== 'EADDRINUSE') throw error;
    await replaceStaleSocket(server, nativePath(paths.socket), error);
  }
  if (process.platform !== 'win32') chmodSync(nativePath(paths.socket), 0o600);
  let closing: Promise<void> | undefined;
  return {
    close() {
      return (closing ??= new Promise<void>(resolve => server.close(() => resolve())));
    },
  };
}
