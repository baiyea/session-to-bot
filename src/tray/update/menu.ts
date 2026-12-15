import type { MenuItem } from '@trayjs/trayjs';
import { joinNative, nativePath, type NativePath } from './path.js';
import { controlPaths } from '../../core/backend/ipc/client.js';
import {
  checkUpdate,
  matchesPackage,
  preparePackage,
  restoreReadyPackage,
  saveReadyIndex,
  type SignedUpdate,
} from './download.js';
import { detectInstallation, readInstallResult, startInstall } from './install.js';
import { version } from '../../version.js';

export function createUpdateMenu(
  changed: () => void,
  handoff: () => void,
  cacheDir: NativePath = joinNative(nativePath(controlPaths().directory), 'updates', 'packages'),
) {
  let update: SignedUpdate | null = null;
  let readyPath: NativePath | undefined;
  let status = '';
  let busy = false;
  let revision = 0;
  let later = false;
  const lifetime = new AbortController();

  function items(): MenuItem[] {
    const result: MenuItem[] = [];
    if (status) result.push({ id: 'update-status', title: status, enabled: false });
    if (readyPath && update) {
      result.push({ id: 'update-install', title: '重启并安装 ' + update.version, enabled: !busy });
      if (!later) result.push({ id: 'update-later', title: '稍后安装', enabled: !busy });
    } else if (update) {
      result.push({
        id: 'update-download',
        title:
          '下载 ' +
          update.version +
          ' · ' +
          update.asset.kind.toUpperCase() +
          ' · ' +
          (update.asset.size / 1024 / 1024).toFixed(1) +
          ' MiB',
        enabled: !busy,
      });
    }
    result.push({ id: 'update-check', title: '检查更新', enabled: !busy });
    return result;
  }
  async function restore() {
    const initial = revision;
    try {
      const installation = await detectInstallation();
      if (!installation) return;
      const restored = await restoreReadyPackage(version, installation.kind, cacheDir);
      const last = await readInstallResult();
      if (revision !== initial) return;
      if (restored) {
        update = restored.update;
        readyPath = restored.path;
      }
      if (last) status = last.message + (last.backupPath ? ' · ' + last.backupPath : '');
      changed();
    } catch (error) {
      if (revision === initial) {
        status = message(error);
        changed();
      }
    }
  }
  async function click(id: string) {
    if (busy) return;
    ++revision;
    if (id === 'update-later') {
      later = true;
      status = '安装包已保留';
      changed();
      return;
    }
    busy = true;
    try {
      const progress =
        id === 'update-install'
          ? '正在准备安装'
          : id === 'update-download'
            ? '正在下载并校验完整安装包'
            : '正在检查更新';
      status = progress;
      changed();
      const installation = await detectInstallation();
      if (!installation) throw new Error('请从已安装的 SessionToBot 客户端检查更新');
      if (id === 'update-check') {
        const found = await checkUpdate(version, installation.kind, undefined, lifetime.signal);
        if (update?.asset.sha256 !== found?.asset.sha256) readyPath = undefined;
        update = found;
        status = found ? '发现新版本 ' + found.version : '当前已是最新版本';
      } else if (id === 'update-download' && update) {
        readyPath = await preparePackage(update.version, update.asset, cacheDir, lifetime.signal);
        await saveReadyIndex(cacheDir, update.envelope);
        status = '完整安装包已校验';
        later = false;
      } else if (id === 'update-install' && update && readyPath) {
        await startInstall({
          installation,
          currentVersion: version,
          targetVersion: update.version,
          asset: update.asset,
          packagePath: readyPath,
          envelope: update.envelope,
        });
        handoff();
      }
    } catch (error) {
      if (
        id === 'update-install' &&
        readyPath &&
        update &&
        !(await matchesPackage(readyPath, update.asset).catch(() => false))
      ) {
        readyPath = undefined;
      }
      status = message(error);
    } finally {
      busy = false;
      changed();
    }
  }
  function message(error: unknown) {
    return error instanceof Error ? error.message : '更新操作失败，请重试';
  }
  return { items, click, restore, close: () => lifetime.abort() };
}
