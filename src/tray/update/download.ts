import { withLease } from './lease.js';
import { createHash, randomUUID, type KeyObject } from 'node:crypto';

import {
  createReadStream,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from './fs.js';
import { joinNative, type NativePath } from './path.js';
import {
  bundledReleaseKeys,
  compareReleaseVersions,
  releaseAssetName,
  RELEASE_INDEX_MAX_BYTES,
  RELEASE_INDEX_NAME,
  RELEASE_REPO,
  verifyReleaseIndex,
  type ReleaseAsset,
  type ReleaseKind,
} from './release-index.js';

export type SignedUpdate = { version: string; asset: ReleaseAsset; envelope: Uint8Array };

class NetworkError extends Error {}
const base = 'https://github.com/' + RELEASE_REPO + '/releases/';

async function transfer(
  url: string,
  accept: (bytes: Uint8Array) => Promise<void>,
  idleMs: number,
  signal?: AbortSignal,
  wholeRequest = false,
) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  let timer: NodeJS.Timeout;
  function refreshTimeout() {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), idleMs);
    timer.unref();
  }
  refreshTimeout();
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      });
    } catch (cause) {
      signal?.throwIfAborted();
      throw new NetworkError('连接失败或超时', { cause });
    }
    if (response.status !== 200 || !response.body)
      throw new NetworkError('HTTP ' + response.status);
    const reader = response.body.getReader();
    try {
      for (;;) {
        if (!wholeRequest) refreshTimeout();
        const { value, done } = await reader.read().catch(cause => {
          signal?.throwIfAborted();
          throw new NetworkError('下载中断', { cause });
        });
        if (done) break;
        await accept(value);
      }
    } finally {
      reader.releaseLock();
    }
  } finally {
    clearTimeout(timer!);
    controller.abort();
  }
}

async function withProxy<T>(url: string, request: (address: string) => Promise<T>) {
  try {
    return await request(url);
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error;
  }
  try {
    return await request('https://gh-proxy.com/' + url);
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error;
    throw new Error('GitHub 和 gh-proxy.com 代理请求均失败，请稍后重试。', { cause: error });
  }
}

export async function checkUpdate(
  currentVersion: string,
  kind: ReleaseKind,
  keys?: ReadonlyMap<string, KeyObject>,
  signal?: AbortSignal,
): Promise<SignedUpdate | null> {
  const trustedKeys = keys ?? bundledReleaseKeys();
  if (!trustedKeys.size) throw new Error('此构建缺少发布公钥，请安装正式发布的版本');
  const envelope = await withProxy(base + 'latest/download/' + RELEASE_INDEX_NAME, async url => {
    const parts: Uint8Array[] = [];
    let length = 0;
    await transfer(
      url,
      async bytes => {
        length += bytes.length;
        if (length > RELEASE_INDEX_MAX_BYTES) throw new Error('版本索引超过大小限制');
        parts.push(bytes);
      },
      12_000,
      signal,
      true,
    );
    return Buffer.concat(parts, length);
  });
  const index = verifyReleaseIndex(envelope, trustedKeys);
  if (compareReleaseVersions(index.version, currentVersion) <= 0) return null;
  const asset = index.assets.find(item => item.kind === kind);
  if (!asset) throw new Error('版本索引缺少当前平台的安装包');
  return { version: index.version, asset, envelope };
}

export async function matchesPackage(path: NativePath, asset: ReleaseAsset) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== asset.size) return false;
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(path)) hash.update(bytes);
    return hash.digest('hex') === asset.sha256;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function preparePackage(
  version: string,
  asset: ReleaseAsset,
  cacheDir: NativePath,
  signal?: AbortSignal,
): Promise<NativePath> {
  if (asset.name !== releaseAssetName(version, asset.kind)) throw new Error('安装包名称无效');
  const path = joinNative(cacheDir, asset.name);
  await mkdir(cacheDir, { mode: 0o700, recursive: true });
  if (await matchesPackage(path, asset)) return path;
  return withLease(
    cacheDir,
    async () => {
      signal?.throwIfAborted();
      if (await matchesPackage(path, asset)) return path;
      return await withProxy(base + 'download/v' + version + '/' + asset.name, async url => {
        const temp = joinNative(cacheDir, 'download-' + process.pid + '-' + randomUUID() + '.part');
        const handle = await open(temp, 'wx', 0o600);
        try {
          try {
            const hash = createHash('sha256');
            let size = 0;
            await transfer(
              url,
              async bytes => {
                size += bytes.length;
                if (size > asset.size) throw new Error('安装包大小校验失败');
                hash.update(bytes);
                await handle.writeFile(bytes);
              },
              60_000,
              signal,
            );
            if (size !== asset.size || hash.digest('hex') !== asset.sha256)
              throw new Error('安装包校验失败，请重新下载');
            await handle.sync();
          } finally {
            await handle.close();
          }
          await rename(temp, path);
          return path;
        } finally {
          await rm(temp, { force: true });
        }
      });
    },
    true,
  );
}

export async function saveReadyIndex(cacheDir: NativePath, envelope: Uint8Array) {
  const temp = joinNative(cacheDir, randomUUID() + '.json.part');
  try {
    await writeFile(temp, envelope, { flag: 'wx', mode: 0o600, flush: true });
    await rename(temp, joinNative(cacheDir, 'ready.json'));
  } finally {
    await rm(temp, { force: true });
  }
}

export async function restoreReadyPackage(
  currentVersion: string,
  kind: ReleaseKind,
  cacheDir: NativePath,
) {
  try {
    for (const entry of await readdir(cacheDir)) {
      const match = /^download-([1-9]\d*)-[a-f0-9-]{36}\.part$/.exec(entry.name);
      if (!match || !entry.isFile()) continue;
      try {
        process.kill(Number(match[1]), 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH')
          await rm(joinNative(cacheDir, entry.name), { force: true });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const record = joinNative(cacheDir, 'ready.json');
  let stat;
  try {
    stat = await lstat(record);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile() || stat.size > RELEASE_INDEX_MAX_BYTES) throw new Error('缓存的版本索引无效');
  const envelope = await readFile(record);
  const index = verifyReleaseIndex(envelope, bundledReleaseKeys());
  if (compareReleaseVersions(index.version, currentVersion) <= 0) return null;
  const asset = index.assets.find(item => item.kind === kind);
  if (!asset) throw new Error('缓存的版本索引缺少安装包');
  const path = joinNative(cacheDir, asset.name);
  if (!(await matchesPackage(path, asset))) return null;
  return { update: { version: index.version, asset, envelope }, path };
}
