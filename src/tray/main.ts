import { isSea } from 'node:sea';
import { fileURLToPath } from 'node:url';
import { Tray } from '@trayjs/trayjs';
import { openAdminBrowser, showStartError } from './browser.js';
import { requestControl } from '../core/backend/ipc/client.js';

import type { BridgeState } from '../core/models.js';
import { createUpdateMenu } from './update/menu.js';
import {
  isInstallInProgress,
  readInstallResult,
  recoverInstallOnLaunch,
} from './update/install.js';
import { showUpdateRecoveryError } from './update/notice.js';
import { trayMenu } from './menu.js';

if (isSea()) {
  try {
    if (await recoverInstallOnLaunch()) process.exit(0);
    if (isInstallInProgress()) {
      const result = await readInstallResult();
      showUpdateRecoveryError(
        result && !result.ok
          ? [result.message, result.backupPath].filter(Boolean).join('\n')
          : '检测到维护锁，请等待更新结束。如果更新已中断，请检查本机数据目录中的升级记录。',
      );
      process.exit(0);
    }
  } catch (error) {
    showUpdateRecoveryError(
      '无法启动更新恢复助手。\n' + (error instanceof Error ? error.message : String(error)),
    );
    process.exit(1);
  }
}

let quitting = false;
let installing = false;

const pending = new Set<Promise<unknown>>();
const windows = process.platform === 'win32';
let menuState: BridgeState | undefined;
let startError: string | undefined;

async function readState(): Promise<BridgeState> {
  const result = await requestControl({ command: 'status' });
  return result.ok
    ? (result.data as { running: boolean }).running
      ? 'running'
      : 'stopped'
    : result.code === 'unavailable'
      ? 'stopped'
      : 'error';
}

const updates = createUpdateMenu(
  () => {
    if (windows && menuState && !quitting) tray.setMenu(trayMenu(menuState, updates.items()));
  },
  () => {
    quitting = true;
    tray.quit();
  },
);

const tray = new Tray({
  icon: {
    png: fileURLToPath(new URL('./assets/tray.png', import.meta.url)),
    ico: fileURLToPath(new URL('./assets/tray.ico', import.meta.url)),
  },
  tooltip: 'SessionToBot',
  // TrayJS on Windows enters TrackPopupMenu immediately. A reply destroys
  // the displayed HMENU and breaks hover, so prepare that menu in advance.
  onMenuRequested: windows ? undefined : async () => trayMenu(await readState(), updates.items()),
  onClicked: id => {
    void click(id).catch(() => reportFailure(id, '操作失败，请检查后台状态后重试', 'unexpected'));
  },
});

function reportFailure(id: string, message: string, code: string) {
  if (quitting) return;
  if (id !== 'start') {
    tray.setTooltip(message);
    return;
  }
  startError = '启动桥接失败 · ' + message;
  tray.setTooltip('SessionToBot · ' + startError);
  if (windows) {
    try {
      showStartError(message, code);
    } catch {
      /* The tooltip remains available. */
    }
  }
}

async function click(id: string) {
  if (quitting) return;
  if (installing) return;
  if (id.startsWith('update-')) {
    if (id !== 'update-install') return updates.click(id);
    if (pending.size) return reportFailure(id, '请等待当前桥接操作完成后再安装', 'busy');
    installing = true;
    try {
      await updates.click(id);
    } finally {
      installing = false;
    }
    return;
  }
  if (id === 'quit') {
    quitting = true;
    updates.close();
    await Promise.allSettled(pending);
    await requestControl({ command: 'daemon.shutdown' });
    tray.quit();
    return;
  }
  if (id !== 'web' && id !== 'start' && id !== 'stop') return;
  startError = undefined;
  const action = requestControl({ command: id === 'web' ? 'web.open' : id });
  pending.add(action);
  const response = await action.finally(() => pending.delete(action));
  if (quitting) return;
  if (!response.ok) return reportFailure(id, response.message, response.code);
  if (id === 'web') {
    await openAdminBrowser((response.data as { url: string }).url);
  } else if (windows) {
    await refreshStatus();
  }
}

let revision = 0;
async function refreshStatus() {
  if (quitting) return;
  const current = ++revision;
  const state = await readState().catch(() => 'error' as const);
  if (quitting || current !== revision) return;
  const items = trayMenu(state, updates.items());
  if (windows && state !== menuState) {
    tray.setMenu(items);
    menuState = state;
  }
  if (state === 'running') startError = undefined;
  tray.setTooltip('SessionToBot · ' + (startError ?? items[0].title));
}

tray.on('ready', () => {
  if (windows) void refreshStatus();
  void updates.restore();
});
tray.on('error', () => {
  process.exitCode = 1;
});
tray.on('close', () => {
  quitting = true;
  updates.close();
  clearInterval(refresh);
});
const refresh = setInterval(refreshStatus, 4_000);
refresh.unref();
