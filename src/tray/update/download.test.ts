import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { withLease } from './lease.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkUpdate, preparePackage, restoreReadyPackage, saveReadyIndex } from './download.js';
import { verifyReleaseIndex } from './release-index.js';

vi.mock('./release-index.js', async importOriginal => ({
  ...(await importOriginal<typeof import('./release-index.js')>()),
  verifyReleaseIndex: vi.fn(),
}));
const keys = new Map([['test', generateKeyPairSync('ed25519').publicKey]]);
const data = 'complete binary';
const asset = {
  kind: 'zip' as const,
  name: 'session-to-bot-0.2.0-win32-x64.zip',
  size: Buffer.byteLength(data),
  sha256: createHash('sha256').update(data).digest('hex'),
};
const index = 'https://github.com/baiyea/session-to-bot/releases/latest/download/update-v1.json';
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'stb-download-'));
  vi.mocked(verifyReleaseIndex).mockReturnValue({
    schema: 1,
    dataFormat: 'stb-jsonl-v1',
    repo: 'baiyea/session-to-bot',
    version: '0.2.0',
    assets: [asset],
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});
describe('release requests', () => {
  it('refuses network checks when the package has no signing key', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(checkUpdate('0.2.0', 'zip', new Map())).rejects.toThrow('发布公钥');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('uses the exact proxy URL only after direct failure', async () => {
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(Error('offline'))
      .mockResolvedValueOnce(new Response('{}'));
    vi.stubGlobal('fetch', fetcher);
    expect(await checkUpdate('0.1.9', 'zip', keys)).toMatchObject({ version: '0.2.0', asset });
    expect(fetcher.mock.calls.map(c => c[0])).toEqual([index, 'https://gh-proxy.com/' + index]);
  });
  it('returns latest and keeps invalid signatures distinct from network errors', async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(new Response('{}')));
    vi.stubGlobal('fetch', fetcher);
    expect(await checkUpdate('0.2.0', 'zip', keys)).toBeNull();
    vi.mocked(verifyReleaseIndex).mockImplementationOnce(() => {
      throw Error('签名错误');
    });
    await expect(checkUpdate('0.1.0', 'zip', keys)).rejects.toThrow('签名错误');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('reports both unavailable routes after two calls', async () => {
    const fetcher = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response('', { status: 503 })));
    vi.stubGlobal('fetch', fetcher);
    await expect(checkUpdate('0.1.0', 'zip', keys)).rejects.toThrow(/代理/);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('deduplicates downloads and validates cache bytes again before reuse', async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(new Response(data)));
    vi.stubGlobal('fetch', fetcher);
    const [first, second] = await Promise.all([
      preparePackage('0.2.0', asset, dir),
      preparePackage('0.2.0', asset, dir),
    ]);
    expect(first).toBe(second);
    expect(await preparePackage('0.2.0', asset, dir)).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await writeFile(first, 'changed');
    await preparePackage('0.2.0', asset, dir);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await readFile(first, 'utf8')).toBe(data);
  });
  it('discards incomplete transfers then restarts with a full GET on the proxy', async () => {
    const truncated = () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.error(Error('disconnect'));
          },
        }),
      );
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(truncated())
      .mockResolvedValueOnce(new Response(data));
    vi.stubGlobal('fetch', fetcher);
    const path = await preparePackage('0.2.0', asset, dir);
    expect(await readFile(path, 'utf8')).toBe(data);
    const url = 'https://github.com/baiyea/session-to-bot/releases/download/v0.2.0/' + asset.name;
    expect(fetcher.mock.calls.map(c => c[0])).toEqual([url, 'https://gh-proxy.com/' + url]);
    expect(fetcher.mock.calls.every(c => !new Headers(c[1]?.headers).has('Range'))).toBe(true);
    expect(await readdir(dir)).toEqual([asset.name]);
  });
  it('rejects corrupted contents without promoting a temp file or retrying a verification error', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('x'.repeat(asset.size)));
    vi.stubGlobal('fetch', fetcher);
    await expect(preparePackage('0.2.0', asset, dir)).rejects.toThrow(/校验/);
    expect(await readdir(dir)).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('restores only a reverified complete cached package, independent of network', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(data));
    vi.stubGlobal('fetch', fetcher);
    const path = await preparePackage('0.2.0', asset, dir);
    await saveReadyIndex(dir, Buffer.from('index'));
    expect(await restoreReadyPackage('0.1.9', 'zip', dir)).toMatchObject({
      path,
      update: { version: '0.2.0' },
    });
    expect(await restoreReadyPackage('0.2.0', 'zip', dir)).toBeNull();
    await writeFile(path, 'changed');
    expect(await restoreReadyPackage('0.1.9', 'zip', dir)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('cleans an abandoned partial without touching arbitrary user files', async () => {
    await writeFile(
      join(dir, 'download-2147483647-12345678-1234-1234-1234-123456789abc.part'),
      'partial',
    );
    await writeFile(join(dir, 'notes.part'), 'save');
    expect(await restoreReadyPackage('0.1.9', 'zip', dir)).toBeNull();
    expect(await readdir(dir)).toEqual(['notes.part']);
  });
  it('does not start a proxy request after explicit cancellation', async () => {
    const stop = new AbortController();
    const fetcher = vi.fn().mockImplementation(async () => {
      stop.abort();
      throw Error('cancelled');
    });
    vi.stubGlobal('fetch', fetcher);
    await expect(preparePackage('0.2.0', asset, dir, stop.signal)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await readdir(dir)).toEqual([]);
  });
  it('waits for another cache writer without downloading a second time', async () => {
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const writer = withLease(dir, async () => {
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    try {
      const preparing = preparePackage('0.2.0', asset, dir);
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(fetcher).not.toHaveBeenCalled();
      await writeFile(join(dir, asset.name), data);
      release.resolve();
      expect(await preparing).toBe(join(dir, asset.name));
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await writer;
    }
  });
  it('bounds total lookup time even if the origin sends occasional bytes', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi
        .fn()
        .mockImplementationOnce(async (_url, options) => {
          return new Response(
            new ReadableStream({
              start(c) {
                const tick = setInterval(() => c.enqueue(new Uint8Array([32])), 1000);
                options.signal.addEventListener(
                  'abort',
                  () => {
                    clearInterval(tick);
                    c.error(Error('timeout'));
                  },
                  { once: true },
                );
              },
            }),
          );
        })
        .mockResolvedValueOnce(new Response('{}'));
      vi.stubGlobal('fetch', fetcher);
      const checking = checkUpdate('0.1.9', 'zip', keys);
      await vi.advanceTimersByTimeAsync(12_000);
      expect(await checking).toMatchObject({ asset });
      expect(fetcher.mock.calls.map(c => c[0])).toEqual([index, 'https://gh-proxy.com/' + index]);
    } finally {
      vi.useRealTimers();
    }
  });
});
