import { isSea } from 'node:sea';
import { fileURLToPath } from 'node:url';
import { Tray } from '@trayjs/trayjs';
import { openAdminBrowser, showStartError } from './browser.js';
import { requestControl } from '../infrastructure/ipc/control-client.js';
import { ensureDaemon } from '../infrastructure/ipc/daemon-client.js';
import type { BridgeState, BridgeStatus } from '../core/models.js';
import { createUpdateMenu } from './update.js';
import {
  isInstallInProgress,
  readInstallResult,
  recoverInstallOnLaunch,
} from '../infrastructure/update/install.js';
import { showUpdateRecoveryError } from '../infrastructure/update/notice.js';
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
let bridgeOperations = 0;
let starting: ReturnType<typeof ensureDaemon> | undefined;
const windows = process.platform === 'win32';
let menuState: BridgeState | undefined;
let startError: string | undefined;

async function readState(): Promise<BridgeState> {
  const result = await requestControl({ command: 'status' });
  return result.ok
    ? (result.data as BridgeStatus).state
    : result.code === 'unavailable'
      ? 'stopped'
      : 'error';
}

const updates = createUpdateMenu(
  () => {
    if (windows && menuState && !quitting) tray.setMenu(trayMenu(menuState, updates.state()));
  },
  () => {
    quitting = true;
    tray.quit();
  },
  () => bridgeOperations > 0,
);

const tray = new Tray({
  icon: {
    png: fileURLToPath(new URL('./assets/tray.png', import.meta.url)),
    ico: fileURLToPath(new URL('./assets/tray.ico', import.meta.url)),
  },
  tooltip: 'SessionToBot',
  // TrayJS on Windows enters TrackPopupMenu immediately. A reply destroys
  // the displayed HMENU and breaks hover, so prepare that menu in advance.
  onMenuRequested: windows ? undefined : async () => trayMenu(await readState(), updates.state()),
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
  if (quitting || updates.installing) return;
  if (id === 'update-install') return updates.click();
  if (id === 'quit') {
    quitting = true;
    updates.close();
    await starting?.catch(() => {});
    await requestControl({ command: 'shutdown' });
    tray.quit();
    return;
  }
  if (id !== 'web' && id !== 'start' && id !== 'stop') return;
  bridgeOperations++;
  try {
    await bridgeClick(id);
  } finally {
    bridgeOperations--;
  }
}

async function bridgeClick(id: 'start' | 'stop' | 'web') {
  startError = undefined;
  if (id !== 'stop') {
    const started = await (starting ??= ensureDaemon().finally(() => {
      starting = undefined;
    }));
    if (quitting) return;
    if (!started.ok) return reportFailure(id, started.message, started.code);
  }
  const response = await requestControl({ command: id === 'web' ? 'openWeb' : id });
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
  const items = trayMenu(state, updates.state());
  if (windows && state !== menuState) {
    tray.setMenu(items);
    menuState = state;
  }
  if (state === 'running') startError = undefined;
  tray.setTooltip('SessionToBot · ' + (startError ?? items[0].title));
}

tray.on('ready', () => {
  if (windows) void refreshStatus();
  if (isSea()) void updates.start();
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
