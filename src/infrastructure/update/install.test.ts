import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativePath } from '../../lib/path.js';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { atomicFile } from './install-files.js';
import { updateLocationKey } from './guard.js';
import { runInstall } from './install.js';
import * as installerPlatform from './install-platform.js';
import * as installerWindows from './install-windows.js';
import { backupData, restoreData } from './install-data.js';
import {
  identity,
  processInstance,
  waitForProcessExit,
  restoreProgram,
  restoreProgramTree,
  retainPortable,
  switchProgram,
} from './install-platform.js';

let temporary: string | undefined;
function fixture() {
  temporary = mkdtempSync(join(tmpdir(), 'stb install with spaces-'));
  const root = nativePath(join(temporary, 'active'));
  const workspace = nativePath(join(temporary, 'work'));
  const stage = nativePath(join(workspace, 'stage'));
  const old = nativePath(join(workspace, 'old'));
  const failed = nativePath(join(workspace, 'failed'));
  const retained = nativePath(join(temporary, 'old-0.1.3'));
  mkdirSync(root);
  mkdirSync(stage, { recursive: true });
  writeFileSync(join(root, 'version'), '0.1.3');
  writeFileSync(join(root, 'user notes'), 'portable data');
  writeFileSync(join(stage, 'version'), '0.1.4');
  const program = {
    kind: 'zip' as const,
    root,
    workspace,
    stage,
    old,
    failed,
    retained,
    original: identity(root)!,
    candidate: identity(stage)!,
  };
  return program;
}
afterEach(() => {
  if (temporary) rmSync(temporary, { recursive: true, force: true });
});

it.each([
  'before rename',
  'after moving old',
  'after moving new',
  'after quarantining new',
  'after restoring old',
])('restores the old portable installation twice after interruption %s', async position => {
  const program = fixture();
  if (position === 'after moving old') renameSync(program.root, program.old);
  if (['after moving new', 'after quarantining new', 'after restoring old'].includes(position)) {
    await switchProgram(program);
    if (position !== 'after moving new') renameSync(program.root, program.failed);
    if (position === 'after restoring old') renameSync(program.old, program.root);
  }
  await restoreProgram(program);
  await restoreProgram(program);
  expect(readFileSync(join(program.root, 'version'), 'utf8')).toBe('0.1.3');
  expect(readFileSync(join(program.root, 'user notes'), 'utf8')).toBe('portable data');
});

it('keeps the complete old portable directory after commit and repeated cleanup', async () => {
  const program = fixture();
  await switchProgram(program);
  retainPortable(program);
  retainPortable(program);
  expect(readFileSync(join(program.root, 'version'), 'utf8')).toBe('0.1.4');
  expect(readFileSync(join(program.retained, 'user notes'), 'utf8')).toBe('portable data');
});

it('preserves the old backup when the target folder has been replaced by an unrecognized directory', async () => {
  const program = fixture();
  renameSync(program.root, program.old);
  mkdirSync(program.root);
  writeFileSync(join(program.root, 'unrelated'), 'leave this here');
  await expect(restoreProgram(program)).rejects.toThrow();
  expect(readFileSync(join(program.root, 'unrelated'), 'utf8')).toBe('leave this here');
  expect(readFileSync(join(program.old, 'version'), 'utf8')).toBe('0.1.3');
});

it('restores a consistent SQLite snapshot with both matching keys after interrupted candidate writes', async () => {
  const program = fixture();
  const home = nativePath(join(temporary!, 'data'));
  const snapshot = nativePath(join(program.workspace, 'data'));
  mkdirSync(home);
  const file = join(home, 'bridge.sqlite');
  const before = new DatabaseSync(file);
  before.exec('PRAGMA journal_mode=WAL; CREATE TABLE state (n); INSERT INTO state VALUES (3)');
  writeFileSync(join(home, 'credentials.key'), Buffer.alloc(32, 11), { mode: 0o600 });
  writeFileSync(join(home, 'control.key'), 'a'.repeat(64), { mode: 0o600 });
  await backupData(home, snapshot);
  before.exec('UPDATE state SET n=4');
  before.close();
  writeFileSync(join(home, 'credentials.key'), Buffer.alloc(32, 12), { mode: 0o600 });
  writeFileSync(join(home, 'control.key'), 'b'.repeat(64), { mode: 0o600 });
  await restoreData(home, snapshot);
  await restoreData(home, snapshot);
  const after = new DatabaseSync(file, { readOnly: true });
  try {
    expect(after.prepare('SELECT n FROM state').get()).toEqual({ n: 3 });
  } finally {
    after.close();
  }
  expect(readFileSync(join(home, 'credentials.key'))).toEqual(Buffer.alloc(32, 11));
  expect(readFileSync(join(home, 'control.key'), 'utf8')).toBe('a'.repeat(64));
  expect(existsSync(join(home, 'unrelated'))).toBe(false);
}, 30_000);

it('does not wait for an unrelated process that reused a previous PID', async () => {
  const executable = nativePath(process.execPath);
  const current = await processInstance(process.pid, executable);
  expect(current).toBeTruthy();
  await waitForProcessExit(process.pid, executable, current + '-old', '托盘');
  expect(await processInstance(process.pid, executable)).toBe(current);
  expect(await processInstance(process.pid, nativePath(executable + '-other'))).toBeUndefined();
});

it('keeps the conflicting durable guard when an updater races a different transaction', () => {
  const program = fixture();
  const guard = nativePath(join(program.workspace, 'upgrade.lock'));
  atomicFile(guard, 'first transaction', true);
  expect(() => atomicFile(guard, 'other transaction', true)).toThrow();
  expect(readFileSync(guard, 'utf8')).toBe('first transaction');
}, 30_000);

it.each(['payload removed', 'payload partly restored', 'old snapshot moved'])(
  'recovers the Setup payload after the uninstaller ran and the process stopped with %s',
  position => {
    const program = { ...fixture(), kind: 'setup' as const };
    mkdirSync(program.old);
    writeFileSync(join(program.old, 'version'), '0.1.3');
    writeFileSync(join(program.old, 'user notes'), 'original extra file');
    const backup = { ...program, backup: identity(program.old)! };
    rmSync(join(program.root, 'version'));
    if (position === 'payload partly restored') {
      writeFileSync(join(program.root, 'interrupted'), 'partial installer output');
    }
    if (position === 'old snapshot moved') {
      renameSync(program.root, program.failed);
      renameSync(program.old, program.root);
    }
    restoreProgramTree(backup);
    restoreProgramTree(backup);
    expect(readFileSync(join(program.root, 'version'), 'utf8')).toBe('0.1.3');
    expect(readFileSync(join(program.root, 'user notes'), 'utf8')).toBe('original extra file');
    if (position === 'payload partly restored') {
      expect(readFileSync(join(program.failed, 'interrupted'), 'utf8')).toBe(
        'partial installer output',
      );
    }
  },
  30_000,
);

it.skipIf(process.platform !== 'win32').each(['complete', 'interrupted', 'stale prepared'])(
  'discards untouched Windows Setup handoffs after installer contention (%s)',
  async scenario => {
    const program = fixture();
    const profile = nativePath(join(realpathSync(temporary!), 'profile'));
    const cache = join(profile, 'updates', 'packages', 'session-to-bot-0.1.4-win32-x64-Setup.exe');
    const state = join(
      realpathSync(temporary!),
      '.session-to-bot-update-' + updateLocationKey(profile),
    );
    const active = join(state, 'active');
    const journal = join(active, 'transaction.json');
    const token = 'a'.repeat(64);
    mkdirSync(active, { recursive: true });
    mkdirSync(join(profile, 'updates', 'packages'), { recursive: true });
    writeFileSync(cache, 'verified download fixture');
    const manifest = join(program.root, 'app', 'package.json');
    const daemon = join(program.root, 'app', 'dist', 'bootstrap', 'daemon.js');
    mkdirSync(join(program.root, 'app', 'dist', 'bootstrap'), { recursive: true });
    writeFileSync(join(program.root, 'SessionToBot.exe'), 'fixture launcher');
    writeFileSync(daemon, 'fixture daemon');
    const writeVersion = (version: string) =>
      writeFileSync(manifest, JSON.stringify({ name: 'session-to-bot', version }));
    writeVersion('0.1.3');
    writeFileSync(
      journal,
      JSON.stringify({
        schema: 1,
        token,
        kind: 'setup',
        root: realpathSync(program.root),
        data: profile,
        currentVersion: '0.1.3',
        targetVersion: '0.1.4',
        ownerPid: process.pid,
        original: program.original,
        phase: 'prepared',
      }),
    );
    const locked = vi
      .spyOn(installerWindows, 'withSetupLease')
      .mockRejectedValue(new Error('另一个 SessionToBot 安装、卸载或更新正在运行'));
    const entry = vi.spyOn(installerPlatform, 'registerLogin').mockResolvedValue(undefined);
    if (scenario === 'interrupted')
      entry.mockRejectedValueOnce(new Error('interrupted before removing the login entry'));
    try {
      if (scenario !== 'stale prepared') {
        const expected = scenario === 'interrupted' ? 'interrupted' : '使用缓存重试';
        await expect(runInstall(journal, true, token.slice(0, 12))).rejects.toThrow(expected);
        expect(JSON.parse(readFileSync(join(state, 'result.json'), 'utf8'))).toMatchObject({
          ok: false,
          message: expect.stringContaining('正在运行'),
        });
      }
      if (scenario === 'interrupted')
        expect(JSON.parse(readFileSync(journal, 'utf8'))).toMatchObject({ phase: 'finished' });
      if (scenario === 'complete') expect(existsSync(journal)).toBe(false);
      writeVersion('0.1.4');
      await runInstall(journal, false, token.slice(0, 12));
      expect(locked).toHaveBeenCalledTimes(scenario === 'stale prepared' ? 0 : 1);
      expect(entry).toHaveBeenLastCalledWith(
        'dev.session-to-bot.update.' + updateLocationKey(profile),
        [join(active, 'update.exe'), join(active, 'helper.mjs'), token.slice(0, 12)],
        true,
      );
      expect(existsSync(journal)).toBe(false);
      expect(JSON.parse(readFileSync(manifest, 'utf8')).version).toBe('0.1.4');
      expect(readFileSync(cache, 'utf8')).toBe('verified download fixture');
    } finally {
      locked.mockRestore();
      entry.mockRestore();
    }
  },
  30_000,
);
