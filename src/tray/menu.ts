import type { MenuItem } from '@trayjs/trayjs';

import type { BridgeState } from '../core/models.js';
import { version } from '../version.js';

export function trayMenu(
  state: BridgeState,
  updates: MenuItem[] = [{ id: 'update-check', title: '检查更新', enabled: true }],
): MenuItem[] {
  const label = {
    stopped: '已停止',
    running: '运行中',
    starting: '正在启动',
    stopping: '正在停止',
    error: '异常',
  }[state];
  return [
    { id: 'status', title: '桥接状态 · ' + label, enabled: false },
    { id: 'web', title: '打开管理后台' },
    { id: 'start', title: '启动桥接', enabled: state === 'stopped' || state === 'error' },
    { id: 'stop', title: '停止桥接', enabled: state === 'running' || state === 'error' },
    { id: 'separator', separator: true },
    { id: 'version', title: '版本 · ' + version, enabled: false },
    ...updates,
    { id: 'quit', title: '退出' },
  ];
}
