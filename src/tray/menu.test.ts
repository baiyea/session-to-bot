import { describe, expect, it } from 'vitest';
import manifest from '../../package.json';
import { trayMenu } from './menu.js';

describe('tray menu', () => {
  it('opens the management interface and exposes the available bridge actions', () => {
    expect(
      trayMenu('stopped')
        .slice(0, 4)
        .map(item => item.id),
    ).toEqual(['status', 'web', 'start', 'stop']);
    expect(trayMenu('stopped').find(item => item.id === 'start')?.enabled).toBe(true);
    expect(trayMenu('running').find(item => item.id === 'start')?.enabled).toBe(false);
    expect(trayMenu('running').find(item => item.id === 'stop')?.enabled).toBe(true);
  });

  it('separates the read-only packaged version and Quit from the bridge actions', () => {
    expect(trayMenu('stopped').slice(4)).toEqual([
      { id: 'separator', separator: true },
      { id: 'version', title: '版本 · ' + manifest.version, enabled: false },
      { id: 'update-check', title: '检查更新', enabled: true },
      { id: 'quit', title: '退出' },
    ]);
  });
});
