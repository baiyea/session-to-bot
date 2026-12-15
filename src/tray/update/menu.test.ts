import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createUpdateMenu } from './menu.js';
import * as download from './download.js';
import * as installer from './install.js';

vi.mock('./install.js', () => ({
  detectInstallation: vi.fn(),
  startInstall: vi.fn(),
  readInstallResult: vi.fn(),
}));
vi.mock('./download.js', () => ({
  checkUpdate: vi.fn(),
  matchesPackage: vi.fn(),
  preparePackage: vi.fn(),
  restoreReadyPackage: vi.fn(),
  saveReadyIndex: vi.fn(),
}));
const cache = await mkdtemp(join(tmpdir(), 'stb-update-menu-'));
afterEach(async () => {
  vi.resetAllMocks();
  await rm(cache, { recursive: true, force: true });
});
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
it('waits for separate check, download and install clicks and hands off exactly once', async () => {
  vi.mocked(installer.detectInstallation).mockResolvedValue(location);
  const available = Promise.withResolvers<typeof signed>();
  vi.mocked(download.checkUpdate).mockReturnValue(available.promise);
  vi.mocked(download.preparePackage).mockResolvedValue('/cache/package');
  const handoff = vi.fn();
  const ui = createUpdateMenu(vi.fn(), handoff, cache);
  const checking = ui.click('update-check');
  await ui.click('update-check');
  available.resolve(signed);
  await checking;
  expect(download.checkUpdate).toHaveBeenCalledTimes(1);
  expect(download.preparePackage).not.toHaveBeenCalled();
  expect(ui.items().find(x => x.id === 'update-download')?.title).toContain('0.2.0');
  await ui.click('update-download');
  expect(ui.items().some(x => x.id === 'update-install')).toBe(true);
  await ui.click('update-later');
  expect(installer.startInstall).not.toHaveBeenCalled();
  await ui.click('update-install');
  expect(installer.startInstall).toHaveBeenCalledOnce();
  expect(handoff).toHaveBeenCalledOnce();
});
it('restores a ready package on startup without checking GitHub', async () => {
  vi.mocked(installer.detectInstallation).mockResolvedValue(location);
  vi.mocked(download.restoreReadyPackage).mockResolvedValue({
    update: signed,
    path: '/cache/package',
  });
  const ui = createUpdateMenu(vi.fn(), vi.fn(), cache);
  await ui.restore();
  expect(ui.items().some(x => x.id === 'update-install')).toBe(true);
  expect(download.checkUpdate).not.toHaveBeenCalled();
});

it('allows re-downloading a ready file that changed before installation', async () => {
  vi.mocked(installer.detectInstallation).mockResolvedValue(location);
  vi.mocked(download.restoreReadyPackage).mockResolvedValue({
    update: signed,
    path: '/cache/package',
  });
  vi.mocked(installer.startInstall).mockRejectedValue(new Error('安装包未通过复验'));
  vi.mocked(download.matchesPackage).mockResolvedValue(false);
  const ui = createUpdateMenu(vi.fn(), vi.fn(), cache);
  await ui.restore();
  await ui.click('update-install');
  expect(ui.items().map(i => i.id)).toContain('update-download');
  expect(ui.items().map(i => i.id)).not.toContain('update-install');
});
