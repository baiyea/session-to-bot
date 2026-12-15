import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { trayMenu } from './menu.js';
import { version } from '../version.js';
import { createUpdateMenu } from './update.js';
import * as download from '../infrastructure/update/download.js';
import * as installer from '../infrastructure/update/install.js';

vi.mock('../infrastructure/update/install.js', () => ({
  detectInstallation: vi.fn(),
  startInstall: vi.fn(),
  readInstallResult: vi.fn(),
}));
vi.mock('../infrastructure/update/download.js', () => ({
  checkUpdate: vi.fn(),
  preparePackage: vi.fn(),
  cleanPartialDownloads: vi.fn(),
}));
const sixHours = 6 * 60 * 60 * 1000;
const handoff = vi.fn();
const changed = vi.fn();
let ui: ReturnType<typeof createUpdateMenu>;
const signed = {
  version: '0.2.0',
  asset: {
    kind: 'zip' as const,
    name: 'session-to-bot-0.2.0-win32-x64.zip',
    size: 450000,
    sha256: 'a'.repeat(64),
  },
  envelope: new Uint8Array([1]),
};
const location = {
  kind: 'zip' as const,
  root: '/portable',
  executable: '/portable/SessionToBot.exe',
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(installer.readInstallResult).mockResolvedValue(undefined);
  vi.mocked(download.cleanPartialDownloads).mockResolvedValue(undefined);
  vi.mocked(installer.detectInstallation).mockResolvedValue(location);
  vi.mocked(download.checkUpdate).mockResolvedValue(signed);
  vi.mocked(download.preparePackage).mockResolvedValue('/cache/package');
  ui = createUpdateMenu(changed, handoff);
});
afterEach(() => {
  ui.close();
  vi.useRealTimers();
  vi.resetAllMocks();
});

const menu = () => trayMenu('running', ui.state()).slice(5);

it('checks on launch and every six hours, silently clearing a stale offer on failure', async () => {
  await ui.start();
  expect(menu()).toEqual([
    { id: 'version', title: '版本 · ' + version + '    新版 0.2.0', enabled: false },
    { id: 'update-install', title: '立即更新', enabled: true },
    { id: 'quit', title: '退出' },
  ]);
  expect(download.preparePackage).not.toHaveBeenCalled();
  vi.mocked(download.checkUpdate).mockRejectedValueOnce(Error('offline'));
  await vi.advanceTimersByTimeAsync(sixHours - 1);
  expect(download.checkUpdate).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(menu()).toEqual(trayMenu('running').slice(5));
  await vi.advanceTimersByTimeAsync(sixHours);
  expect(download.checkUpdate).toHaveBeenCalledTimes(3);
  expect(menu()[1].title).toBe('立即更新');
  ui.close();
  await vi.advanceTimersByTimeAsync(sixHours);
  expect(download.checkUpdate).toHaveBeenCalledTimes(3);
});

it('stays quiet when current, offline, or unable to verify an index', async () => {
  vi.mocked(download.checkUpdate)
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(Error('offline'))
    .mockRejectedValueOnce(Error('签名错误'));
  await ui.start();
  for (let i = 0; i < 3; i++) {
    expect(menu()).toEqual(trayMenu('running').slice(5));
    await ui.click();
    if (i < 2) await vi.advanceTimersByTimeAsync(sixHours);
  }
  expect(download.preparePackage).not.toHaveBeenCalled();
  expect(handoff).not.toHaveBeenCalled();
});

it('downloads and hands off only once from one click, even during a scheduled check', async () => {
  await ui.start();
  const pending = Promise.withResolvers<string>();
  vi.mocked(download.preparePackage).mockReturnValueOnce(pending.promise);
  const installing = ui.click();
  await ui.click();
  await vi.advanceTimersByTimeAsync(sixHours);
  expect(menu()[1]).toMatchObject({ enabled: false });
  expect(download.checkUpdate).toHaveBeenCalledOnce();
  expect(download.preparePackage).toHaveBeenCalledOnce();
  expect(installer.startInstall).not.toHaveBeenCalled();
  pending.resolve('/cache/package');
  await installing;
  expect(installer.startInstall).toHaveBeenCalledExactlyOnceWith({
    installation: location,
    currentVersion: version,
    targetVersion: signed.version,
    asset: signed.asset,
    packagePath: '/cache/package',
    envelope: signed.envelope,
  });
  expect(handoff).toHaveBeenCalledOnce();
});

it('keeps the bridge running after a failed download until the user clicks again', async () => {
  vi.mocked(download.preparePackage).mockRejectedValueOnce(Error('offline'));
  await ui.start();
  await ui.click();
  await vi.advanceTimersByTimeAsync(sixHours);
  expect(download.preparePackage).toHaveBeenCalledOnce();
  expect(installer.startInstall).not.toHaveBeenCalled();
  expect(handoff).not.toHaveBeenCalled();
  expect(menu()[1]).toMatchObject({ title: '立即更新', enabled: true });
  await ui.click();
  expect(handoff).toHaveBeenCalledOnce();
});

it('ignores late results after quitting during a download', async () => {
  await ui.start();
  const pending = Promise.withResolvers<string>();
  vi.mocked(download.preparePackage).mockReturnValueOnce(pending.promise);
  const installing = ui.click();
  await vi.advanceTimersByTimeAsync(0);
  ui.close();
  pending.resolve('/cache/package');
  await installing;
  expect(installer.startInstall).not.toHaveBeenCalled();
  expect(handoff).not.toHaveBeenCalled();
});
