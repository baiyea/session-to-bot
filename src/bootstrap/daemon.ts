import { guardForExecutable } from '../infrastructure/update/guard.js';
import { existsSync, lstatSync, readFileSync } from '../lib/fs.js';
import { version } from '../version.js';
import { isAbsoluteNative, joinNative, type NativePath } from '../lib/path.js';
import { createClaudeAgent } from '../agents/claude/agent.js';
import { createCodexAgent } from '../agents/codex/agent.js';
import { createDesktopQueue } from '../agents/codex/desktop-queue.js';
import { desktopExecutable } from '../agents/codex/desktop-readiness.js';
import { robotNameLookup } from '../channels/dingtalk/name.js';
import { createDingTalkProvisioner } from '../channels/dingtalk/provisioning.js';
import {
  controlExecutable,
  controlPaths,
  startControlServer,
} from '../infrastructure/ipc/control.js';
import { assemble as createRuntime } from './registry.js';
import { BindingConflictError, openStore } from '../infrastructure/sqlite/store.js';
import { createAdminWeb } from '../infrastructure/web/web-server.js';
import {
  errorResponse,
  noncePattern,
  validProof,
  type ControlResponse,
} from '../infrastructure/ipc/control-protocol.js';

function readUpgradeLock(file: NativePath) {
  let info;
  try {
    info = lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (
    !info.isFile() ||
    info.size > 16_384 ||
    (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))
  )
    throw new Error('升级锁无效');
  const lock: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (
    !lock ||
    typeof lock !== 'object' ||
    !('token' in lock) ||
    typeof lock.token !== 'string' ||
    !noncePattern.test(lock.token) ||
    !('executable' in lock) ||
    typeof lock.executable !== 'string' ||
    !isAbsoluteNative(lock.executable)
  )
    throw new Error('升级锁无效');
  return { token: lock.token, executable: lock.executable };
}

function sameExecutable(expected: string, actual: string) {
  return process.platform === 'win32'
    ? expected.toLowerCase() === actual.toLowerCase()
    : expected === actual;
}

export async function startDaemon(paths = controlPaths(), upgradeToken?: string) {
  const lockFile = joinNative(paths.directory, 'upgrade.lock');
  const executable = await controlExecutable();
  const weixinEnabled = process.env.SESSION_TO_BOT_WEIXIN === '1';
  const programLock = guardForExecutable(executable);
  const identity = { pid: process.pid, protocolVersion: 1, version, executable };
  function checkStartup() {
    const lock = readUpgradeLock(lockFile);
    const program = programLock && readUpgradeLock(programLock);
    if (
      program &&
      (!lock ||
        !validProof(program.token, upgradeToken) ||
        !validProof(program.token, lock.token) ||
        !sameExecutable(program.executable, executable))
    )
      throw new Error('该安装正在更新，请稍后启动');
    if (upgradeToken === undefined && !lock) return;
    if (
      !lock ||
      !sameExecutable(lock.executable, executable) ||
      !validProof(lock.token, upgradeToken)
    )
      throw new Error('升级尚未完成');
  }
  checkStartup();

  let runtime: ReturnType<typeof createRuntime> | undefined;
  let store: ReturnType<typeof openStore> | undefined;
  let web: ReturnType<typeof createAdminWeb> | undefined;
  let cleanup: NodeJS.Timeout | undefined;
  let startupFailure: ControlResponse | undefined;
  let phase: 'running' | 'pausing' | 'paused' | 'standby' = upgradeToken ? 'standby' : 'running';
  let transactionToken = upgradeToken;
  let resuming: Promise<void> | undefined;
  let resumeFailure: Extract<ControlResponse, { ok: false }> | undefined;
  let closing = false;
  const inFlight = new Set<Promise<ControlResponse>>();

  const server = await startControlServer(async request => {
    if (closing) return errorResponse('unavailable', '后台正在退出');
    if ('token' in request) {
      const lock = readUpgradeLock(lockFile);
      if (
        !lock ||
        !sameExecutable(lock.executable, executable) ||
        !validProof(lock.token, request.token) ||
        (transactionToken && !validProof(transactionToken, request.token))
      )
        return errorResponse('upgrade_unauthorized', '升级事务或安装路径不匹配');
      if (startupFailure || !store)
        return startupFailure ?? errorResponse('starting', '后台正在启动');
      switch (request.command) {
        case 'upgradeHealth':
          return {
            ok: true,
            data: {
              ...identity,
              phase: resuming && phase === 'standby' && !resumeFailure ? 'resuming' : phase,
              maintenance: phase !== 'running',
              ...(phase === 'standby' && { resumeRobotCount: store.listRobots().length }),
              ...(resumeFailure && { resumeError: resumeFailure.message }),
              weixinEnabled,
              wasRunning: runtime?.isRunning(),
            },
          };
        case 'pauseUpgrade': {
          if (phase === 'paused') return { ok: true, data: { wasRunning: runtime?.isRunning() } };
          if (phase !== 'running' || !runtime) return errorResponse('maintenance', '后台正在维护');
          phase = 'pausing';
          transactionToken = request.token;
          try {
            const result = await runtime.pauseUpgrade(request.timeoutMs ?? 30_000);
            if (result.ok) phase = 'paused';
            return result;
          } finally {
            if (phase === 'pausing') {
              phase = 'running';
              transactionToken = undefined;
            }
          }
        }
        case 'shutdownUpgrade':
          if ((phase !== 'paused' && phase !== 'standby') || resuming)
            return errorResponse('maintenance', '后台尚未暂停');
          await stopAndClose(true);
          return { ok: true };
        case 'resumeUpgrade':
          if (phase === 'pausing') return errorResponse('maintenance', '后台尚未暂停');
          if (phase === 'paused') {
            runtime?.resumeUpgrade();
            phase = 'running';
            transactionToken = undefined;
          }
          if (phase === 'running') return { ok: true };
          if (resumeFailure) return resumeFailure;
          resuming ??= resumeAfterStartup(request.wasRunning)
            .catch(() => {
              resumeFailure = {
                ok: false,
                code: 'upgrade_resume_failed',
                message: '恢复后台运行状态失败',
              };
            })
            .finally(() => {
              resuming = undefined;
            });
          return { ok: true };
      }
    }

    if (request.command === 'status') {
      if (startupFailure) return startupFailure;
      if (phase === 'standby')
        return { ok: true, data: { ...identity, state: 'stopped', robots: [], maintenance: true } };
      if (runtime) {
        const status = await runtime.handle(request);
        if (status.ok)
          return {
            ok: true,
            data: { ...(status.data as object), ...identity, maintenance: phase !== 'running' },
          };
      }
    }
    if (phase !== 'running' || existsSync(lockFile))
      return errorResponse('maintenance', '后台维护中');
    if (request.command === 'shutdown') return stopAndClose(false);
    if (!runtime) return startupFailure ?? errorResponse('starting', '后台正在启动');
    const result = runtime.handle(request);
    inFlight.add(result);
    try {
      const response = await result;
      if (
        response.ok &&
        request.command === 'getSessionWorkspace' &&
        request.key.agent === 'codex'
      ) {
        const data = response.data as { readiness?: string };
        return { ok: true, data: { ...data, desktopReadiness: data.readiness } };
      }
      return response;
    } finally {
      inFlight.delete(result);
    }
  }, paths);

  async function stopAndClose(forUpgrade: boolean) {
    closing = true;
    try {
      if (forUpgrade) {
        try {
          await runtime?.shutdownUpgrade();
        } finally {
          await Promise.allSettled(inFlight);
        }
        return { ok: true } as const;
      }
      return (await runtime?.stop()) ?? { ok: true };
    } finally {
      setImmediate(() => {
        void shutdown();
      });
    }
  }

  function onSignal() {
    const forUpgrade = phase !== 'running' || existsSync(lockFile);
    void Promise.resolve(resuming)
      .catch(() => {})
      .then(async () => {
        if (!closing) await stopAndClose(forUpgrade);
      })
      .catch(() => {});
  }

  async function shutdown() {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    clearInterval(cleanup);
    await Promise.all([server.close(), closeResources()]);
  }

  async function closeResources() {
    try {
      await web?.close();
    } finally {
      store?.close();
    }
  }

  function activate() {
    if (runtime) return runtime;
    if (!store) throw new Error('桥接数据库未打开');
    store.recoverInterrupted();
    store.purgeExpiredMessages(Date.now());
    web = createAdminWeb();
    runtime = createRuntime({
      store,
      weixinEnabled,
      credentials: store.credentials,
      agent: {
        listSessions: async options =>
          createCodexAgent(await desktopExecutable()).listSessions(options),
      },
      claude: createClaudeAgent(),
      desktopQueue: createDesktopQueue(),
      openWeb: web.open,
      provisioner: createDingTalkProvisioner(),
      robotName: robotNameLookup(paths.directory),
    });
    const activeStore = store;
    cleanup = setInterval(
      () => {
        if (closing || phase !== 'running' || existsSync(lockFile)) return;
        try {
          activeStore.purgeExpiredMessages(Date.now());
        } catch {
          console.error('机器人消息清理失败');
        }
      },
      60 * 60 * 1000,
    ).unref();
    return runtime;
  }

  async function resumeAfterStartup(wasRunning: boolean) {
    const instance = activate();
    const response = wasRunning
      ? await instance.handle({ command: 'start' })
      : ({ ok: true } as const);
    if (!response.ok) {
      resumeFailure = response;
      return;
    }
    phase = 'running';
    transactionToken = undefined;
  }

  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    checkStartup();
    store = openStore(joinNative(paths.directory, 'bridge.sqlite'));
    if (phase === 'standby') store.verify();
    else activate();
  } catch (error) {
    if (phase === 'running' && error instanceof BindingConflictError) {
      startupFailure = errorResponse('binding_conflict', error.message);
      return;
    }
    await shutdown();
    throw error;
  }
}

if (import.meta.main) {
  const token = process.env.SESSION_TO_BOT_UPGRADE_TOKEN;
  delete process.env.SESSION_TO_BOT_UPGRADE_TOKEN;
  void startDaemon(controlPaths(), token).catch(error => {
    const unavailable = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
    if (!unavailable) console.error('桥接后台启动失败');
    process.exit(unavailable ? 0 : 1);
  });
}
