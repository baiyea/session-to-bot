import { joinNative } from '../lib/path.js';
import { controlPaths } from '../infrastructure/ipc/control-protocol.js';
import {
  checkUpdate,
  cleanPartialDownloads,
  preparePackage,
  type SignedUpdate,
} from '../infrastructure/update/download.js';
import {
  detectInstallation,
  readInstallResult,
  startInstall,
} from '../infrastructure/update/install.js';
import { version } from '../version.js';

const checkInterval = 6 * 60 * 60 * 1000;

export function createUpdateMenu(
  changed: () => void,
  handoff: () => void,
  bridgeBusy = () => false,
) {
  const cacheDir = joinNative(controlPaths().directory, 'updates', 'packages');
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let timer: NodeJS.Timeout | undefined;
  let update: SignedUpdate | null = null;
  let phase: 'downloading' | 'installing' | undefined;
  let notice: string | undefined;
  let revision = 0;

  async function check() {
    if (phase || signal.aborted) return;
    const current = ++revision;
    let found: SignedUpdate | null = null;
    try {
      const installation = await detectInstallation();
      if (installation && !signal.aborted)
        found = await checkUpdate(version, installation.kind, undefined, signal);
    } catch {
      // An unavailable or untrusted index cannot advertise a version.
    }
    if (signal.aborted || current !== revision) return;
    const previous = update;
    update = found;
    if (previous?.version !== found?.version) {
      notice = undefined;
      changed();
    }
  }

  async function start() {
    if (timer || signal.aborted) return;
    timer = setInterval(check, checkInterval);
    timer.unref();
    void cleanPartialDownloads(cacheDir).catch(() => {});
    const result = readInstallResult().catch(() => undefined);
    await check();
    const last = await result;
    if (!signal.aborted && revision === 1 && last && (!last.ok || last.backupPath)) {
      notice = [last.message, last.backupPath].filter(Boolean).join(' · ');
      changed();
    }
  }

  async function click() {
    if (!update || phase || signal.aborted) return;
    ++revision;
    const { asset, envelope, version: targetVersion } = update;
    notice = undefined;
    phase = 'downloading';
    changed();
    try {
      const packagePath = await preparePackage(targetVersion, asset, cacheDir, signal);
      if (signal.aborted) return;
      phase = 'installing';
      changed();
      const installation = await detectInstallation();
      if (signal.aborted) return;
      if (!installation || installation.kind !== asset.kind)
        throw new Error('安装方式已变化，请重新打开托盘');
      if (bridgeBusy()) throw new Error('请等待当前桥接操作完成后再更新');
      await startInstall({
        installation,
        currentVersion: version,
        targetVersion,
        asset,
        packagePath,
        envelope,
      });
      handoff();
    } catch (error) {
      if (signal.aborted) return;
      notice =
        phase === 'downloading'
          ? '下载或校验失败'
          : error instanceof Error
            ? error.message
            : '安装准备失败';
      phase = undefined;
      changed();
    }
  }

  function close() {
    clearInterval(timer);
    lifetime.abort();
  }

  return {
    start,
    click,
    close,
    state: () => ({ latest: update?.version, phase, notice }),
    get installing() {
      return phase === 'installing';
    },
  };
}
