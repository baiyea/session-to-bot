import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from '../../lib/fs.js';
import { createServer } from 'node:net';
import { joinNative, nativePath } from '../../lib/path.js';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { validProof } from '../../core/backend/ipc/client.js';
import { issueBootstrap, sign } from './web-auth.js';

export async function isOwnedAdmin(origin: string, key: string) {
  const challenge = randomBytes(32).toString('hex');
  try {
    const response = await fetch(origin + '/api/ready', {
      headers: { 'x-session-to-bot-ready': challenge },
      redirect: 'error',
      signal: AbortSignal.timeout(750),
    });
    return (
      response.status === 204 &&
      validProof(sign(key, 'ready', challenge), response.headers.get('x-session-to-bot-proof'))
    );
  } catch {
    return false;
  }
}

function loopbackPort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close();
      if (address && typeof address === 'object') resolve(address.port);
      else reject(new Error('无法分配本机端口'));
    });
  });
}

function entryPoint() {
  const root = nativePath(fileURLToPath(new URL('../../../', import.meta.url)));
  const choices = [
    joinNative(root, 'web', 'src', 'web', 'server.js'),
    joinNative(root, 'src', 'web', '.next', 'standalone', 'src', 'web', 'server.js'),
  ];
  const entry = choices.find(existsSync);
  if (!entry) throw new Error('Next.js standalone 产物不存在');
  return entry;
}

export function createAdminWeb() {
  type Endpoint = { origin: string; secret: string };
  let child: ChildProcess | undefined;
  let endpoint: Endpoint | undefined;
  let launch: Promise<Endpoint> | undefined;
  let closed = false;

  async function start() {
    const entry = entryPoint();
    for (let attempt = 0; attempt < 3; attempt++) {
      const port = await loopbackPort();
      if (closed) throw new Error('管理后台已关闭');
      const address = 'http://127.0.0.1:' + port;
      const secret = randomBytes(32).toString('hex');
      const processChild = spawn(process.execPath, [entry], {
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          HOSTNAME: '127.0.0.1',
          PORT: String(port),
          SESSION_TO_BOT_WEB_SECRET: secret,
          SESSION_TO_BOT_WEB_ORIGIN: address,
          NEXT_TELEMETRY_DISABLED: '1',
        },
      });
      child = processChild;
      const exited = () => {
        if (child === processChild) {
          child = undefined;
          endpoint = undefined;
        }
      };
      processChild.once('error', exited);
      processChild.once('exit', exited);
      for (let retry = 0; retry < 70 && child === processChild && !closed; retry++) {
        if (await isOwnedAdmin(address, secret)) {
          endpoint = { origin: address, secret };
          return endpoint;
        }
        await delay(125);
      }
      if (child === processChild) {
        processChild.kill();
        child = undefined;
      }
    }
    throw new Error('无法启动本机管理后台');
  }

  return {
    async open() {
      if (closed) throw new Error('管理后台已关闭');
      const { origin, secret } =
        endpoint ??
        (await (launch ??= start().finally(() => {
          launch = undefined;
        })));
      const url = new URL(origin);
      url.hash = new URLSearchParams({ bootstrap: issueBootstrap(secret) }).toString();
      return url.href;
    },
    async close() {
      closed = true;
      const owned = child;
      if (!owned || owned.exitCode !== null) return;
      const exited = new Promise<void>(resolve => owned.once('exit', () => resolve()));
      owned.kill();
      await Promise.race([exited, delay(2_000, undefined, { ref: false })]);
      if (owned.exitCode === null && owned.signalCode === null) owned.kill('SIGKILL');
    },
  };
}
