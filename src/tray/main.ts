import { fileURLToPath } from 'node:url';
import { Tray } from '@trayjs/trayjs';
import { openAdminBrowser, showStartError } from './browser.js';
import { requestControl } from '../core/backend/ipc/client.js';

import type { BridgeState } from '../core/models.js';
import { trayMenu } from './menu.js';

let quitting = false;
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

const tray = new Tray({
  icon: {
    png: fileURLToPath(new URL('./assets/tray.png', import.meta.url)),
    ico: fileURLToPath(new URL('./assets/tray.ico', import.meta.url)),
  },
  tooltip: 'SessionToBot',
  // TrayJS on Windows enters TrackPopupMenu immediately. A reply destroys
  // the displayed HMENU and breaks hover, so prepare that menu in advance.
  onMenuRequested: windows ? undefined : async () => trayMenu(await readState()),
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
  if (id === 'quit') {
    quitting = true;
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
  const items = trayMenu(state);
  if (windows && state !== menuState) {
    tray.setMenu(items);
    menuState = state;
  }
  if (state === 'running') startError = undefined;
  tray.setTooltip('SessionToBot · ' + (startError ?? items[0].title));
}

if (windows) tray.on('ready', refreshStatus);
tray.on('error', () => {
  process.exitCode = 1;
});
tray.on('close', () => {
  quitting = true;
  clearInterval(refresh);
});
const refresh = setInterval(refreshStatus, 4_000);
refresh.unref();
