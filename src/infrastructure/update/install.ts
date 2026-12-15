import { updateLocationKey as key, programGuard } from './guard.js';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { controlPaths } from '../ipc/control-protocol.js';
import { requestControl } from '../ipc/control-client.js';
import { copyFileSync, mkdirSync, realpathSync, rmSync } from '../../lib/fs.js';
import {
  joinNative,
  nativeName,
  nativeParent,
  nativePath,
  type NativePath,
} from '../../lib/path.js';
import {
  bundledReleaseKeys,
  compareReleaseVersions,
  RELEASE_INDEX_MAX_BYTES,
  releaseAssetName,
  verifyReleaseIndex,
  type ReleaseAsset,
} from '../../lib/release-index.js';
import type { ControlRequest, ControlResponse } from '../../core/commands.js';
import { backupData, restoreData } from './install-data.js';
import { withSetupLease } from './install-windows.js';
import {
  application,
  backupProgram,
  checkProgramIdle,
  checkSeparated,
  cleanSetupMarker,
  detachImage,
  identity,
  ownsWorkspace,
  probeWritable,
  processInstance,
  programExecutable,
  registerLogin,
  restoreProgram,
  restrictDirectory,
  retainPortable,
  samePath,
  stageProgram,
  switchProgram,
  verifyApplication,
  waitForProcessExit,
  type Installation,
  type Program,
} from './install-platform.js';
import {
  atomicFile,
  checkPrivate,
  fileDigest,
  fileInfo,
  mkdirPrivate,
  readRegular,
  requireSpace,
  syncDirectory,
  syncFile,
} from './install-files.js';

export { detectInstallation } from './install-platform.js';

type Phase = 'prepared' | 'quiescing' | 'switching' | 'committed' | 'restored' | 'finished';
type Transaction = {
  schema: 1;
  token: string;
  kind: ReleaseAsset['kind'];
  root: string;
  data: string;
  currentVersion: string;
  targetVersion: string;
  ownerPid: number;
  ownerInstance?: string;
  phase: Phase;
  original: string;
  candidate?: string;
  backup?: string;
  hadDaemon?: boolean;
  weixin?: boolean;
  wasRunning?: boolean;
  reason?: string;
  ok?: boolean;
  reopened?: boolean;
  loginRemoved?: boolean;
};

type StartInstall = {
  installation: Installation;
  currentVersion: string;
  targetVersion: string;
  asset: ReleaseAsset;
  packagePath: string;
  envelope: Uint8Array;
};

class InstallBusyError extends Error {}

type Result = { ok: boolean; message: string; backupPath?: string };
type Health = {
  pid: number;
  executable: string;
  version: string;
  protocolVersion: number;
  phase: 'running' | 'pausing' | 'paused' | 'standby' | 'resuming';
  maintenance: boolean;
  resumeRobotCount?: number;
  resumeError?: string;
  wasRunning?: boolean;
  weixinEnabled?: boolean;
};

const handoffToken = (tx: { token: string }) => tx.token.slice(0, 12);

function locations(data: NativePath, lexical = data) {
  const id = key(data);
  const state = joinNative(nativeParent(data), '.session-to-bot-update-' + id);
  const active = joinNative(state, 'active');
  const launcher = joinNative(active, process.platform === 'win32' ? 'update.exe' : 'update');
  const script = joinNative(active, 'helper.mjs');
  const journal = joinNative(active, 'transaction.json');
  const index = joinNative(active, 'index.json');
  const result = joinNative(state, 'result.json');
  const guard = joinNative(lexical, 'upgrade.lock');
  return {
    state,
    active,
    launcher,
    script,
    journal,
    index,
    result,
    guard,
    label: 'dev.session-to-bot.update.' + id,
  };
}

function programOf(tx: Transaction): Program {
  const root = nativePath(tx.root);
  const parent = nativeParent(root);
  const workspace = joinNative(parent, '.stb-update-' + tx.token.slice(0, 20));
  return {
    kind: tx.kind,
    root,
    workspace,
    stage: joinNative(workspace, 'stage'),
    old: joinNative(workspace, 'old'),
    failed: joinNative(workspace, 'failed'),
    retained: joinNative(
      parent,
      nativeName(root).slice(0, 120) + '-backup-' + tx.currentVersion + '-' + tx.token.slice(0, 8),
    ),
    original: tx.original,
    candidate: tx.candidate,
    backup: tx.backup,
    token: tx.token,
  };
}

function readTransaction(path: NativePath): Transaction {
  const tx = JSON.parse(readRegular(path).toString()) as Transaction;
  if (
    tx.schema !== 1 ||
    !/^[a-f0-9]{64}$/.test(tx.token) ||
    !['dmg', 'setup', 'zip'].includes(tx.kind) ||
    typeof tx.root !== 'string' ||
    typeof tx.data !== 'string' ||
    !/^[0-9]+:[0-9]+$/.test(tx.original) ||
    (tx.candidate !== undefined && !/^[0-9]+:[0-9]+$/.test(tx.candidate)) ||
    (tx.backup !== undefined && !/^[0-9]+:[0-9]+$/.test(tx.backup)) ||
    !['prepared', 'quiescing', 'switching', 'committed', 'restored', 'finished'].includes(
      tx.phase,
    ) ||
    !Number.isSafeInteger(tx.ownerPid) ||
    tx.ownerPid <= 0 ||
    (tx.ownerInstance !== undefined &&
      (typeof tx.ownerInstance !== 'string' ||
        !tx.ownerInstance.length ||
        tx.ownerInstance.length > 128)) ||
    compareReleaseVersions(tx.currentVersion, tx.targetVersion) >= 0
  )
    throw new Error('更新事务记录无效');
  return tx;
}

function signedAsset(input: Pick<Transaction, 'targetVersion' | 'kind'>, envelope: Uint8Array) {
  const release = verifyReleaseIndex(envelope, bundledReleaseKeys());
  const asset = release.assets.find(entry => entry.kind === input.kind);
  if (release.version !== input.targetVersion || !asset) throw new Error('更新包与签名索引不匹配');
  return asset;
}

function managedCache(data: NativePath, version: string, kind: ReleaseAsset['kind']) {
  return joinNative(data, 'updates', 'packages', releaseAssetName(version, kind));
}

function validateLocations(tx: Transaction, path: NativePath) {
  const paths = controlPaths(tx.data);
  const data = realpathSync(paths.directory);
  const loc = locations(data, paths.directory);
  if (!samePath(loc.journal, path)) throw new Error('事务记录不在当前用户更新目录内');
  checkPrivate(data);
  checkPrivate(loc.state);
  checkPrivate(loc.active);
  const program = programOf(tx);
  const parent = nativeParent(program.root);
  if (!samePath(parent, realpathSync(parent))) throw new Error('安装目录上级路径已变化');
  const installable =
    (tx.kind === 'dmg' && process.platform === 'darwin' && process.arch === 'arm64') ||
    (tx.kind !== 'dmg' && process.platform === 'win32' && process.arch === 'x64');
  if (!installable) throw new Error('安装记录与当前系统不匹配');
  checkSeparated(program.root, data);
  checkSeparated(program.root, program.workspace);
  checkSeparated(program.root, loc.state);
  checkSeparated(loc.state, program.workspace);
  checkSeparated(data, program.workspace);
  return { paths, loc, program };
}

// A process-bound lock is released by the OS when the tray or helper dies.
async function withLease<T>(state: NativePath, work: () => Promise<T>, wait = false) {
  const server = createServer(socket => socket.destroy());
  const port = 49_152 + (parseInt(key(state).slice(0, 4), 16) % 16_384);
  for (let retry = 0; ; retry++) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      break;
    } catch (error) {
      server.removeAllListeners('error');
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || !wait || retry >= 30)
        throw new InstallBusyError('已有更新正在处理中');
      await delay(100);
    }
  }
  try {
    return await work();
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

function detached(
  executable: NativePath,
  args: string[],
  directory: NativePath,
  env: NodeJS.ProcessEnv,
) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: directory,
      env,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve(child.pid!);
    });
  });
}

async function ownerIsCurrent(tx: Transaction, executable: NativePath) {
  return Boolean(
    tx.ownerInstance && (await processInstance(tx.ownerPid, executable)) === tx.ownerInstance,
  );
}

function establishGuard(path: NativePath, body: { token: string; executable: string }) {
  if (fileInfo(path)) {
    const former = JSON.parse(readRegular(path).toString()) as typeof body;
    if (former.token === body.token && former.executable === body.executable) return;
    throw new Error('安装或数据目录已被其他维护操作占用：' + path);
  }
  atomicFile(path, JSON.stringify(body), true);
}

function ownsGuard(path: NativePath, token: string) {
  if (!fileInfo(path)) return false;
  try {
    return (JSON.parse(readRegular(path).toString()) as { token?: string }).token === token;
  } catch {
    return false;
  }
}

function releaseGuard(path: NativePath, token: string) {
  if (!ownsGuard(path, token)) return;
  rmSync(path, { force: true });
  syncDirectory(nativeParent(path));
}

function cleanCompleted(loc: ReturnType<typeof locations>, token: string) {
  if (!fileInfo(loc.journal)) return;
  const tx = readTransaction(loc.journal);
  if (tx.token !== token || tx.phase !== 'finished' || !tx.reopened || !tx.loginRemoved) return;
  try {
    rmSync(loc.launcher, { force: true });
  } catch (error) {
    // Windows cannot remove the copied executable until the helper exits.
    if (
      process.platform === 'win32' &&
      ['EBUSY', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')
    )
      return;
    throw error;
  }
  rmSync(loc.active, { recursive: true, force: true });
}

function untouchedSetup(tx: Transaction, loc: ReturnType<typeof locations>, program: Program) {
  return (
    tx.kind === 'setup' &&
    tx.phase === 'prepared' &&
    !ownsGuard(loc.guard, tx.token) &&
    !ownsGuard(programGuard(program.root), tx.token) &&
    !fileInfo(program.workspace)
  );
}

async function completeSetupHandoff(loc: ReturnType<typeof locations>, token: string) {
  if (!fileInfo(loc.journal)) return;
  const tx = readTransaction(loc.journal);
  if (tx.token !== token || tx.kind !== 'setup' || tx.phase !== 'finished' || !tx.reopened) return;
  if (!tx.loginRemoved) {
    await registerLogin(loc.label, [loc.launcher, loc.script, handoffToken(tx)], true);
    atomicFile(loc.journal, JSON.stringify({ ...tx, loginRemoved: true }));
  }
  cleanCompleted(loc, token);
}

async function retireSetup(loc: ReturnType<typeof locations>, tx: Transaction, reason: string) {
  const result: Result = { ok: false, message: '更新已延期，已保留安装包 · ' + reason };
  atomicFile(loc.result, JSON.stringify(result));
  // A transaction that touched neither installation nor data has no bridge or tray to restart.
  atomicFile(loc.journal, JSON.stringify({ ...tx, ok: false, phase: 'finished', reopened: true }));
  await completeSetupHandoff(loc, tx.token);
  return result.message;
}

export function isInstallInProgress() {
  if (fileInfo(joinNative(controlPaths().directory, 'upgrade.lock'))) return true;
  const launcher = nativePath(process.execPath);
  if (!/^(SessionToBot|SessionToBot.exe)$/i.test(nativeName(launcher))) return false;
  const root =
    process.platform === 'darwin'
      ? nativeParent(nativeParent(nativeParent(launcher)))
      : nativeParent(launcher);
  return Boolean(fileInfo(programGuard(root)));
}

export async function recoverInstallOnLaunch() {
  const paths = controlPaths();
  if (!fileInfo(paths.directory)) return false;
  const loc = locations(realpathSync(paths.directory), paths.directory);
  if (!fileInfo(loc.journal)) return false;
  let tx: Transaction;
  try {
    tx = readTransaction(loc.journal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || !fileInfo(loc.journal)) return false;
    throw error;
  }
  const { program } = validateLocations(tx, loc.journal);
  if (!samePath(realpathSync(nativePath(process.execPath)), programExecutable(program)))
    return false;
  const child = process.env.SESSION_TO_BOT_UPDATE_REOPEN === tx.token;
  delete process.env.SESSION_TO_BOT_UPDATE_REOPEN;
  if (tx.phase === 'prepared') {
    if (await ownerIsCurrent(tx, programExecutable(program))) return true;
    if (untouchedSetup(tx, loc, program)) {
      try {
        const retired = await withLease(loc.state, async () => {
          if (!fileInfo(loc.journal)) return true;
          const current = readTransaction(loc.journal);
          if (current.token !== tx.token || !untouchedSetup(current, loc, programOf(current)))
            return false;
          await retireSetup(loc, current, '上次安装未开始');
          return true;
        });
        if (retired) return false;
      } catch (error) {
        if (!(error instanceof InstallBusyError)) throw error;
      }
    }
  }
  if (
    tx.phase === 'finished' &&
    (tx.reopened || child) &&
    !ownsGuard(loc.guard, tx.token) &&
    !ownsGuard(programGuard(program.root), tx.token)
  ) {
    void delay(1000, undefined, { ref: false })
      .then(() =>
        withLease(
          loc.state,
          async () => {
            if (tx.kind === 'setup' && tx.reopened) await completeSetupHandoff(loc, tx.token);
            else cleanCompleted(loc, tx.token);
          },
          true,
        ),
      )
      .catch(() => {});
    return false;
  }
  await detached(loc.launcher, [loc.script, handoffToken(tx)], loc.active, process.env);
  return true;
}

export async function readInstallResult(): Promise<Result | undefined> {
  const { directory } = controlPaths();
  if (!fileInfo(directory)) return;
  const loc = locations(realpathSync(directory), directory);
  if (!fileInfo(loc.result)) return;
  checkPrivate(loc.state);
  return JSON.parse(readRegular(loc.result).toString()) as Result;
}

export async function startInstall(input: StartInstall) {
  const paths = controlPaths();
  mkdirSync(paths.directory, { recursive: true, mode: 0o700 });
  const data = realpathSync(paths.directory);
  checkPrivate(data);
  const loc = locations(data, paths.directory);
  const { installation, currentVersion, targetVersion } = input;
  const root = installation.root;
  if (
    !samePath(realpathSync(root), root) ||
    !samePath(realpathSync(nativePath(process.execPath)), installation.executable) ||
    !samePath(programExecutable(installation), installation.executable) ||
    compareReleaseVersions(currentVersion, targetVersion) >= 0
  )
    throw new Error('当前安装位置或更新版本已变化');
  if (
    samePath(root, nativeParent(root)) ||
    fileInfo(root)?.dev !== fileInfo(nativeParent(root))?.dev
  )
    throw new Error('安装目录必须位于可写卷的普通子目录中');
  checkSeparated(root, data);
  checkSeparated(root, loc.state);
  const asset = signedAsset({ targetVersion, kind: installation.kind }, input.envelope);
  if (
    asset.name !== input.asset.name ||
    asset.sha256 !== input.asset.sha256 ||
    asset.size !== input.asset.size ||
    asset.kind !== input.asset.kind
  )
    throw new Error('缓存中的安装包和签名索引不一致');
  const cached = managedCache(paths.directory, targetVersion, installation.kind);
  if (
    !samePath(nativePath(input.packagePath), cached) ||
    (await fileDigest(cached, asset.size)) !== asset.sha256
  )
    throw new Error('缓存中的安装包未通过复验，请重新下载');
  if (!fileInfo(loc.state)) {
    try {
      mkdirPrivate(loc.state);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  checkPrivate(loc.state);

  await withLease(loc.state, async () => {
    await restrictDirectory(loc.state);
    if (fileInfo(loc.active)) {
      if (fileInfo(loc.journal)) {
        const previous = readTransaction(loc.journal);
        if (previous.phase !== 'finished' || !previous.reopened || !previous.loginRemoved)
          throw new Error('上一次更新尚未完成，请重新打开托盘或重新登录后重试');
      }
      rmSync(loc.active, { recursive: true, force: true });
    }
    mkdirPrivate(loc.active);
    const token = randomBytes(32).toString('hex');
    const args = [loc.launcher, loc.script, handoffToken({ token })];
    try {
      if (fileInfo(loc.guard) || fileInfo(programGuard(root)))
        throw new Error('安装或数据目录正在维护中');
      const ownerInstance = await processInstance(process.pid, installation.executable);
      if (!ownerInstance) throw new Error('无法核对交接托盘的进程身份');
      const tx: Transaction = {
        schema: 1,
        token,
        kind: installation.kind,
        root,
        data: paths.directory,
        currentVersion,
        targetVersion,
        ownerPid: process.pid,
        ownerInstance,
        original: identity(root)!,
        phase: 'prepared',
        weixin: process.env.SESSION_TO_BOT_WEIXIN === '1',
      };
      verifyApplication(tx.kind, root, tx.currentVersion);
      probeWritable(nativeParent(root));
      requireSpace(loc.state, BigInt(asset.size) + 128n * 1024n ** 2n);
      copyFileSync(installation.executable, loc.launcher);
      copyFileSync(
        joinNative(
          application(installation),
          'dist',
          'infrastructure',
          'update',
          'helper-bundle.js',
        ),
        loc.script,
      );
      syncFile(loc.launcher);
      syncFile(loc.script);
      atomicFile(loc.index, input.envelope);
      atomicFile(loc.journal, JSON.stringify(tx));
      syncDirectory(loc.state);
      await registerLogin(loc.label, args);
      await detached(
        loc.launcher,
        [loc.script, handoffToken(tx), '--begin'],
        loc.active,
        process.env,
      );
    } catch (error) {
      // Keep the journal if the login entry cannot be reliably unregistered.
      await registerLogin(loc.label, args, true);
      rmSync(loc.active, { recursive: true, force: true });
      throw error;
    }
  });
}

function failure(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export async function runInstall(
  transactionPath: string,
  begin = false,
  expectedToken?: string,
): Promise<void> {
  const journal = nativePath(transactionPath);
  if (!fileInfo(journal)) return;
  const tx = readTransaction(journal);
  if (expectedToken !== undefined && handoffToken(tx) !== expectedToken) return;
  const { paths, loc, program } = validateLocations(tx, journal);
  const installationGuard = programGuard(program.root);
  const executable = programExecutable(program);
  const daemonEnv = () => ({
    ...process.env,
    SESSION_TO_BOT_HOME: tx.data,
    SESSION_TO_BOT_WEIXIN: tx.weixin ? '1' : '',
  });
  const guard = { token: tx.token, executable };
  const loginArgs = [loc.launcher, loc.script, handoffToken(tx)];
  const archive = joinNative(loc.active, releaseAssetName(tx.targetVersion, tx.kind));
  const snapshot = joinNative(loc.active, 'data');
  const helperLock = () => establishGuard(loc.guard, guard);
  const save = (phase: Phase) => {
    atomicFile(journal, JSON.stringify({ ...tx, phase }));
    tx.phase = phase;
  };
  const call = (request: ControlRequest) => requestControl(request, paths);
  const okay = (response: ControlResponse) => {
    if (!response.ok) throw new Error(response.message);
    return response.data;
  };
  function authenticated(response: ControlResponse, version: string) {
    const answer = okay(response) as Health;
    if (
      !Number.isSafeInteger(answer?.pid) ||
      answer.pid <= 0 ||
      answer.version !== version ||
      answer.protocolVersion !== 1 ||
      typeof answer.executable !== 'string' ||
      !samePath(answer.executable, executable)
    )
      throw new Error('本机后台路径或版本与更新事务不匹配');
    return answer;
  }
  async function health(version: string, retry = false) {
    for (let attempt = 0; ; attempt++) {
      const response = await call({ command: 'upgradeHealth', token: tx.token });
      if (response.ok) return authenticated(response, version);
      if (response.code === 'unavailable' && !retry) return;
      if (!['starting', 'unavailable', 'control_failed'].includes(response.code) || attempt >= 79)
        throw new Error(response.message);
      await delay(150);
    }
  }
  async function afterPause(version: string) {
    for (let attempt = 0; ; attempt++) {
      const live = await health(version);
      if (live?.phase !== 'pausing') return live;
      if (attempt >= 80) throw new Error('后台仍在等待在途任务结束');
      await delay(500);
    }
  }
  async function shutDown(version: string) {
    const live = await health(version);
    if (!live) return;
    const instance = await processInstance(live.pid, executable);
    okay(await call({ command: 'shutdownUpgrade', token: tx.token }));
    await waitForProcessExit(live.pid, executable, instance, '后台');
  }
  async function launchMaintenance(version: string) {
    verifyApplication(tx.kind, program.root, version);
    const script = joinNative(application(program), 'dist', 'bootstrap', 'daemon.js');
    const pid = await detached(executable, [script], program.root, {
      ...daemonEnv(),
      SESSION_TO_BOT_UPGRADE_TOKEN: tx.token,
    });
    const ready = await health(version, true);
    if (!ready || ready.pid !== pid || !ready.maintenance || ready.phase !== 'standby')
      throw new Error('候选后台未在独立维护模式启动');
    return ready;
  }
  async function resume(version: string) {
    const status = await call({ command: 'status' });
    if (!ownsGuard(loc.guard, tx.token)) {
      if (status.ok) {
        authenticated(status, version);
        if ((status.data as Health).maintenance) throw new Error('发现未识别的后台维护事务');
        return;
      }
      if (status.code !== 'unavailable') throw new Error(status.message);
      helperLock();
    }
    let live = (await afterPause(version)) ?? (await launchMaintenance(version));
    const pid = live.pid;
    // Connections are sequential, and the wait must grow with the number of saved robots.
    const deadline = Date.now() + 120_000 + 60_000 * (live.resumeRobotCount ?? 0);
    while (live.pid === pid) {
      if (live.phase === 'running') return;
      if (live.resumeError) {
        // Close the failed attempt so a later recovery can start a fresh daemon.
        await shutDown(version).catch(() => {});
        throw new Error(live.resumeError);
      }
      if (Date.now() >= deadline) throw new Error('后台恢复运行超时');
      if (live.phase !== 'resuming') {
        const result = await call({
          command: 'resumeUpgrade',
          token: tx.token,
          wasRunning: tx.wasRunning ?? false,
        });
        if (!result.ok && !['control_failed', 'unavailable'].includes(result.code)) okay(result);
      }
      await delay(250);
      live = (await health(version, true))!;
    }
    throw new Error('恢复期间后台进程已更换');
  }

  async function perform() {
    await waitForProcessExit(tx.ownerPid, executable, tx.ownerInstance, '托盘');
    const envelope = readRegular(loc.index, RELEASE_INDEX_MAX_BYTES);
    const asset = signedAsset(tx, envelope);
    const cached = managedCache(paths.directory, tx.targetVersion, tx.kind);
    // The installer opens this private copy after the final digest check.
    copyFileSync(cached, archive);
    if ((await fileDigest(archive, asset.size)) !== asset.sha256)
      throw new Error('完整安装包复验失败');
    establishGuard(installationGuard, guard);
    await stageProgram(program, archive, tx.targetVersion);
    tx.candidate = program.candidate;
    const status = await call({ command: 'status' });
    if (status.ok) authenticated(status, tx.currentVersion);
    else if (status.code !== 'unavailable') throw new Error(status.message);
    tx.hadDaemon = status.ok;
    save('quiescing');
    helperLock();
    const live = await health(tx.currentVersion);
    if (live) {
      tx.hadDaemon = true;
      if (typeof live.weixinEnabled === 'boolean') tx.weixin = live.weixinEnabled;
      tx.wasRunning = live.wasRunning ?? false;
      save('quiescing');
      const paused = okay(await call({ command: 'pauseUpgrade', token: tx.token })) as {
        wasRunning: boolean;
      };
      tx.wasRunning = paused.wasRunning;
      save('quiescing');
      await shutDown(tx.currentVersion);
    }
    await checkProgramIdle(program);
    await backupData(paths.directory, snapshot);
    await backupProgram(program, tx.currentVersion);
    tx.backup = program.backup;
    if (tx.kind === 'setup' && (await fileDigest(archive, asset.size)) !== asset.sha256)
      throw new Error('完整安装包复验失败');
    save('switching');
    await switchProgram(program, tx.kind === 'setup' ? archive : undefined, tx.targetVersion);
    await launchMaintenance(tx.targetVersion);
    tx.ok = true;
    save('committed');
  }

  async function rollback() {
    if (tx.phase === 'switching') {
      await shutDown(tx.targetVersion);
      if (!ownsWorkspace(program)) throw new Error('无法确认安装备份目录的归属');
      for (let attempt = 0; ; attempt++) {
        try {
          await checkProgramIdle(program, archive);
          break;
        } catch (error) {
          if (tx.kind !== 'setup' || attempt >= 30) throw error;
          await delay(1000);
        }
      }
      await restoreProgram(program);
      verifyApplication(tx.kind, program.root, tx.currentVersion);
      await restoreData(paths.directory, snapshot);
    }
    if (tx.phase === 'quiescing' && ownsGuard(loc.guard, tx.token)) {
      const paused = await afterPause(tx.currentVersion);
      if (paused?.phase === 'paused') tx.wasRunning = paused.wasRunning ?? tx.wasRunning;
    }
    tx.ok = false;
    save('restored');
  }

  async function resumeProgram() {
    const version = tx.ok ? tx.targetVersion : tx.currentVersion;
    verifyApplication(tx.kind, program.root, version);
    if (tx.hadDaemon) await resume(version);
    else if (tx.ok && ownsGuard(loc.guard, tx.token)) await shutDown(version);
  }

  async function finalize() {
    await resumeProgram();
    const owned = ownsWorkspace(program);
    if (tx.ok) {
      if (tx.kind === 'zip' && !owned && identity(program.retained) !== program.original)
        throw new Error('无法确认旧便携版备份位置');
      if (owned) retainPortable(program);
      cleanSetupMarker(program);
      const cached = managedCache(paths.directory, tx.targetVersion, tx.kind);
      const canonical = managedCache(realpathSync(paths.directory), tx.targetVersion, tx.kind);
      const asset = signedAsset(tx, readRegular(loc.index, RELEASE_INDEX_MAX_BYTES));
      const matches = await fileDigest(cached, asset.size).catch(() => '');
      if (matches === asset.sha256 && samePath(realpathSync(cached), canonical))
        rmSync(cached, { force: true });
    }
    if (owned) await detachImage(program);
    const failed = owned && fileInfo(program.failed);
    const result: Result = {
      ok: Boolean(tx.ok),
      message: tx.ok
        ? '已更新至 ' + tx.targetVersion
        : '更新已延期或恢复至 ' + tx.currentVersion + ' · ' + (tx.reason ?? '更新中断'),
      ...(tx.ok && tx.kind === 'zip' && { backupPath: program.retained }),
      ...(!tx.ok && failed && { backupPath: program.failed }),
    };
    atomicFile(loc.result, JSON.stringify(result));
    for (const artifact of [archive, snapshot]) rmSync(artifact, { recursive: true, force: true });
    if (owned && !failed) rmSync(program.workspace, { recursive: true, force: true });
    save('finished');
  }

  async function reopen() {
    releaseGuard(loc.guard, tx.token);
    releaseGuard(installationGuard, tx.token);
    if (!tx.reopened) {
      if (!(await ownerIsCurrent(tx, executable))) {
        await detached(executable, [], program.root, {
          ...daemonEnv(),
          SESSION_TO_BOT_UPDATE_REOPEN: tx.token,
        });
      }
      tx.reopened = true;
      save('finished');
    }
    if (!tx.loginRemoved) {
      await registerLogin(loc.label, loginArgs, true);
      tx.loginRemoved = true;
      save('finished');
    }
    cleanCompleted(loc, tx.token);
  }

  async function installOrRecover() {
    try {
      if (tx.phase === 'prepared' && begin) {
        try {
          await perform();
        } catch (error) {
          if (readTransaction(journal).phase === 'committed') throw error;
          tx.reason = failure(error);
          save(tx.phase);
        }
      }
      if (['prepared', 'quiescing', 'switching'].includes(tx.phase)) await rollback();
      if (tx.phase === 'finished') {
        if (!tx.reopened) await resumeProgram();
      } else {
        await finalize();
      }
      await reopen();
    } catch (error) {
      const result: Result = {
        ok: false,
        message: '更新需要恢复 · ' + failure(error),
        backupPath: fileInfo(program.workspace) ? program.workspace : loc.active,
      };
      atomicFile(loc.result, JSON.stringify(result));
      throw new Error(result.message + '\n恢复位置：' + result.backupPath);
    }
  }

  async function runSetup() {
    if (tx.phase === 'finished' && tx.reopened) return completeSetupHandoff(loc, tx.token);
    const untouched = untouchedSetup(tx, loc, program);
    if (untouched && !begin) return retireSetup(loc, tx, '上次安装未开始');
    let acquired = false;
    let deferred: string | undefined;
    try {
      await withSetupLease(tx.token, async () => {
        acquired = true;
        if (untouched) {
          try {
            if (identity(program.root) !== program.original) throw new Error('原安装目录已变化');
            verifyApplication(tx.kind, program.root, tx.currentVersion);
          } catch {
            deferred = await retireSetup(loc, tx, '当前安装已变化，请重新打开托盘。');
            return;
          }
        }
        await installOrRecover();
      });
    } catch (error) {
      if (acquired || !untouched) throw error;
      deferred = await retireSetup(
        loc,
        tx,
        failure(error) + '。请关闭其他安装或卸载程序，再打开托盘使用缓存重试。',
      );
    }
    if (deferred) throw new Error(deferred);
  }

  await withLease(
    loc.state,
    async () => {
      if (!fileInfo(journal)) return;
      // Re-read after waiting so another completed helper cannot be replayed.
      const current = readTransaction(journal);
      if (current.token !== tx.token) return;
      Object.assign(tx, current);
      Object.assign(program, programOf(tx));
      if (tx.kind === 'setup') await runSetup();
      else await installOrRecover();
    },
    begin,
  ).catch(error => {
    if (!(error instanceof InstallBusyError)) throw error;
  });
}
