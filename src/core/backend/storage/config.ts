import { createServer } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { readFile, mkdir, chmod, realpath, open, rename, rm } from 'node:fs/promises';
import { z } from 'zod';
import { bindingSchema } from '../../commands.ts';
export function dataRoot() {
  return resolve(process.env.SESSION_TO_BOT_HOME || join(homedir(), '.session-to-bot'));
}
const id = z.string().min(1);
const schema = z
  .strictObject({
    robots: z.array(
      z.strictObject({
        id,
        name: id,
        account: id,
        channelId: id,
        credentials: z.record(z.string(), z.unknown()),
      }),
    ),
    bindings: bindingSchema.array(),
    channelState: z.record(z.string(), z.unknown()),
  })
  .refine(({ robots, bindings }) => {
    const unique = (keys: string[]) => new Set(keys).size === keys.length;
    return (
      unique(robots.map(r => r.id)) &&
      unique(robots.map(r => JSON.stringify([r.channelId, r.account]))) &&
      unique(bindings.map(b => b.robotId)) &&
      unique(bindings.map(b => b.id)) &&
      unique(bindings.map(b => JSON.stringify([b.agent, b.sessionId]))) &&
      bindings.every(b => robots.some(r => r.id === b.robotId))
    );
  });
export type Config = z.infer<typeof schema>;
export type Store = Awaited<ReturnType<typeof openConfig>>;
function restrict(root: string) {
  const options = { windowsHide: true, encoding: 'utf8' as const };
  const sid = execFileSync(
    join(process.env.SystemRoot!, 'System32', 'whoami.exe'),
    ['/user', '/fo', 'csv', '/nh'],
    options,
  ).match(/S-1-[0-9-]+/)?.[0];
  if (!sid) throw Error('无法确认数据目录所有者');
  execFileSync(
    join(process.env.SystemRoot!, 'System32', 'icacls.exe'),
    [root, '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F'],
    options,
  );
}
export async function openConfig(
  directory = dataRoot(),
  before?: (phase: string) => void,
  readOnly = false,
) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const root = await realpath(directory);
  const win = process.platform === 'win32';
  const hash = createHash('sha256')
    .update(win ? root.toLowerCase() : root)
    .digest('hex');
  // Kernel releases the exclusive listener even on abrupt process exit.
  const lock = createServer(socket => socket.destroy());
  await new Promise<void>((ok, fail) => {
    lock.once('error', () => fail(Object.assign(Error('目录已锁定'), { code: 'locked' })));
    lock.listen(
      win
        ? { path: '\\\\.\\pipe\\stb-lock-' + hash }
        : { host: '127.0.0.1', port: 20000 + (parseInt(hash.slice(0, 8), 16) % 25000) },
      ok,
    );
  });
  let pendingWrites = 0;
  let queue = Promise.resolve(),
    closed = false;
  async function close() {
    closed = true;
    await queue;
    await new Promise<void>(resolve => lock.close(() => resolve()));
  }
  const file = join(root, '.session-to-bot.config.json');
  let current: Config = { robots: [], bindings: [], channelState: {} };
  async function persist(next: Config) {
    const tmp = join(root, '.' + randomUUID() + '.tmp');
    try {
      const handle = await open(tmp, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(next));
        before?.('flush');
        await handle.sync();
      } finally {
        await handle.close();
      }
      before?.('replace');
      await rename(tmp, file);
    } finally {
      await rm(tmp, { force: true }).catch(() => {});
    }
  }
  try {
    if (win) restrict(root);
    else await chmod(root, 0o700);
    try {
      current = schema.parse(JSON.parse(await readFile(file, 'utf8')));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('无法读取配置 ' + file);
      if (!readOnly) await persist(current);
    }
  } catch (e) {
    await close();
    throw e;
  }
  function updateConfig<T>(change: (c: Config) => T) {
    if (closed || readOnly) return Promise.reject<T>(Error('closed'));
    pendingWrites++;
    const job = queue.then(async () => {
      const draft = structuredClone(current);
      const value = await change(draft);
      const next = schema.parse(JSON.parse(JSON.stringify(draft)));
      await persist(next).catch(() => {
        throw Object.assign(Error('保存本机配置失败'), { code: 'config_write_failed' });
      });
      current = next;
      return value;
    });
    queue = job.then(
      () => {},
      () => {},
    );
    return job.finally(() => {
      pendingWrites--;
    });
  }
  return {
    file,
    root,
    close,
    writing: () => pendingWrites > 0,
    readConfig: () => structuredClone(current),
    updateConfig,
  };
}
