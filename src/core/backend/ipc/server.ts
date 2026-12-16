import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { controlRequest, responses, type Request, type Response } from '../../commands.js';
import { createConnection, createServer, type Server } from 'node:net';
import {
  controlPaths,
  executableGuard,
  errorResponse,
  frames,
  noncePattern,
  proof,
  validProof,
  type ControlPaths,
} from './client.js';

export { controlPaths };

export function maintenanceGuard(paths: ControlPaths, candidate?: string) {
  const executable = realpathSync.native(process.execPath);
  function ownsLock(token: string) {
    if (!noncePattern.test(token)) return false;
    try {
      const guard = JSON.parse(readFileSync(paths.updateGuard, 'utf8'));
      return guard.token === token && guard.executable === executable;
    } catch {
      return false;
    }
  }
  const standby = candidate !== undefined;
  const programGuard = executableGuard(executable);
  const checkStartup = () => {
    if (
      standby
        ? !ownsLock(candidate)
        : existsSync(paths.updateGuard) || (programGuard && existsSync(programGuard))
    )
      throw Error('正在安装更新');
  };
  return { standby, ownsLock, checkStartup };
}
const errno = (error: unknown) => (error as NodeJS.ErrnoException).code;

function privateDirectory(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (
    !stat.isDirectory() ||
    (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
  ) {
    throw new Error('应用数据目录必须仅对当前用户开放');
  }
}

function ensureKey(path: string) {
  const existing = () => readFileSync(path, 'utf8');
  try {
    return existing();
  } catch (error) {
    if (errno(error) !== 'ENOENT') throw error;
  }
  const temp = path + '.' + randomBytes(8).toString('hex');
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

async function replaceStaleSocket(server: Server, path: string, originalError: unknown) {
  const guard = path + '.lock';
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
  handler: (r: Request) => Promise<Response>,
  paths: ControlPaths = controlPaths(),
) {
  privateDirectory(paths.directory);
  if (process.platform !== 'win32') privateDirectory(paths.socketDirectory);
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
      const command = controlRequest.safeParse(request).data;
      if (!command) return end(errorResponse('invalid_request', '管理命令无效'));
      socket.setTimeout(90_000);
      end(responses[command.command].parse(await handler(command)));
    })().catch(() => {
      if (!socket.destroyed) end(errorResponse('control_failed', '本机管理操作失败'));
    });
  });
  try {
    await listen(server, paths.socket);
  } catch (error) {
    if (process.platform === 'win32' || errno(error) !== 'EADDRINUSE') throw error;
    await replaceStaleSocket(server, paths.socket, error);
  }
  if (process.platform !== 'win32') chmodSync(paths.socket, 0o600);
  let closing: Promise<void> | undefined;
  return {
    close() {
      return (closing ??= new Promise<void>(resolve => server.close(() => resolve())));
    },
  };
}
import type { robots } from '../robots.js';
import { ManagementError, type bindings } from '../bind.js';
import type { Store } from '../storage/config.js';
import type { messages } from '../storage/messages.js';
import type { Agent, Channel, WebLifecycle } from '../../ports.js';
export function dispatcher({
  registry,
  links,
  store,
  history,
  web,
  agents,
  channels,
  shutdown,
  version,
  ownsLock,
  standby = false,
  busy,
}: {
  ownsLock?: (token: string) => boolean;
  standby?: boolean;
  busy?: () => boolean;
  registry: ReturnType<typeof robots>;
  links: ReturnType<typeof bindings>;
  store: Store;
  history: ReturnType<typeof messages>;
  web: WebLifecycle;
  agents: Map<string, Agent>;
  channels: Map<string, Channel>;
  shutdown: () => void;
  version: string;
}) {
  function agent(id: string) {
    const port = agents.get(id);
    if (!port) throw new ManagementError('agent_missing', '未注册的 Agent');
    return port;
  }
  const status = () => ({ pid: process.pid, running: registry.running(), version });
  let operations = 0;
  let exiting = false;
  async function dispatch(r: Request) {
    switch (r.command) {
      case 'update.health':
      case 'update.shutdown':
        if (!ownsLock?.(r.data.token)) throw new ManagementError('unauthorized', '更新事务不匹配');
        if (r.command === 'update.health')
          return {
            pid: process.pid,
            executable: realpathSync.native(process.execPath),
            version,
            standby,
          };
        if (operations || busy?.() || store.writing() || registry.authorizing())
          throw new ManagementError('busy', '仍有消息或管理操作正在处理，请稍后安装');
        // Both the idle check and connection invalidation run before the first await.
        exiting = true;
        await registry.setRunning(false);
        setImmediate(shutdown);
        return null;
      case 'status':
        return status();
      case 'start':
      case 'stop':
        await registry.setRunning(r.command === 'start');
        return status();
      case 'daemon.shutdown':
        await registry.setRunning(false);
        setImmediate(shutdown);
        return status();
      case 'web.open':
        return { url: await web.open() };
      case 'channel.list':
        return [...channels.values()].map(c => c.description);
      case 'channel.robot.list':
        return registry.list();
      case 'channel.robot.show':
        return registry.show(r.data.robotId);
      case 'channel.robot.add':
      case 'channel.robot.update':
        return registry.setup(r.data);
      case 'channel.robot.validate':
        await registry.validate(r.data);
        return null;
      case 'channel.robot.remove':
        await registry.remove(r.data.robotId);
        return null;
      case 'channel.robot.test':
        await registry.test(r.data.robotId);
        return null;
      case 'auth.status':
        return registry.step(r.data.id);
      case 'auth.pin':
        return registry.step(r.data.id, r.data.pin);
      case 'auth.cancel':
        await registry.cancel(r.data.id);
        return null;
      case 'channel.bind':
        return links.bind(r.data);
      case 'channel.unbind':
        await links.unbind(r.data);
        return null;
      case 'channel.binding.list':
        return store.readConfig().bindings;
      case 'channel.message.list':
        return history.listMessages(r.data);
      case 'agents.list':
        return [...agents.values()].map(({ id, name, executionHint }) => ({
          id,
          name,
          executionHint,
        }));
      case 'agents.session.list':
        return agent(r.data.agent).listSessions();
      case 'agents.session.show':
        return agent(r.data.agent).getSession(r.data.sessionId);
    }
  }
  return async (request: Request): Promise<Response> => {
    const ordinary = request.command !== 'update.health' && request.command !== 'update.shutdown';
    if (exiting || (standby && ordinary)) return errorResponse('maintenance', '正在安装更新');
    if (ordinary) operations++;
    try {
      return responses[request.command].parse({ ok: true, data: await dispatch(request) });
    } catch (e) {
      if ((e as { code?: string })?.code === 'config_write_failed')
        return errorResponse('config_write_failed', '保存失败，请检查数据目录权限和剩余空间');
      if (e instanceof ManagementError) return errorResponse(e.code, e.message);
      if ((e as { code?: string })?.code === 'session_missing')
        return errorResponse('session_missing', '原会话不存在');
      return errorResponse('control_failed', '操作失败，请检查配置、授权和网络');
    } finally {
      if (ordinary) operations--;
    }
  };
}
