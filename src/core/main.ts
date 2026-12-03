import { joinNative } from '../lib/path.js';
import { createCodexAgent } from '../agents/codex/agent.js';
import { createProjectAgent } from '../agents/codex/project-agent.js';
import { createDesktopQueue, createWindowsDesktopQueue } from '../agents/codex/desktop-queue.js';
import { checkDesktopReadiness } from '../agents/codex/desktop-readiness.js';
import { createDingTalkProvisioner } from '../channels/dingtalk/provisioning.js';
import { codexExecutable } from '../agents/codex/executable.js';
import { controlPaths, startControlServer } from './control.js';
import { createRuntime } from './runtime.js';
import { BindingConflictError, openStore } from './store.js';
import { createAdminWeb } from './web-server.js';
import { errorResponse, type ControlResponse } from './control-protocol.js';

export async function startDaemon(paths = controlPaths()) {
  let runtime: ReturnType<typeof createRuntime> | undefined;
  let startupFailure: ControlResponse | undefined;
  let closeRuntime = async () => {};
  let closing = false;
  const server = await startControlServer(async request => {
    if (closing) return errorResponse('unavailable', '后台正在退出');
    if (request.command === 'shutdown') {
      closing = true;
      const response = await runtime?.stop();
      setImmediate(() => {
        void shutdown();
      });
      return response ?? { ok: true };
    }
    return startupFailure ?? runtime?.handle(request) ?? errorResponse('starting', '后台正在启动');
  }, paths);

  function onSignal() {
    if (closing) return;
    closing = true;
    void Promise.resolve(runtime?.stop()).finally(shutdown);
  }

  async function shutdown() {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await Promise.all([server.close(), closeRuntime()]);
  }

  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    const store = openStore(joinNative(paths.directory, 'bridge.sqlite'));
    const executable = codexExecutable();
    const projectAgent = createProjectAgent(
      executable,
      joinNative(paths.directory, 'codex-projects'),
    );
    const web = createAdminWeb();
    let cleanup: NodeJS.Timeout | undefined;
    closeRuntime = async () => {
      clearInterval(cleanup);
      await projectAgent.close();
      await web.close();
      store.close();
    };
    store.recoverInterrupted();
    store.purgeExpiredMessages(Date.now());
    cleanup = setInterval(
      () => {
        try {
          store.purgeExpiredMessages(Date.now());
        } catch {
          console.error('机器人消息清理失败');
        }
      },
      60 * 60 * 1000,
    ).unref();
    runtime = createRuntime({
      store,
      credentials: store.credentials,
      agent: createCodexAgent(executable),
      projectAgent,
      desktopQueue:
        process.platform === 'win32'
          ? createWindowsDesktopQueue()
          : createDesktopQueue(executable, (session, signal, turnId) =>
              checkDesktopReadiness(session, signal, executable, turnId),
            ),
      openWeb: web.open,
      provisioner: createDingTalkProvisioner(),
    });
  } catch (error) {
    if (error instanceof BindingConflictError) {
      startupFailure = errorResponse('binding_conflict', error.message);
      return;
    }
    await shutdown();
    throw error;
  }
}

if (import.meta.main) {
  void startDaemon().catch(error => {
    const unavailable = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
    if (!unavailable) console.error('桥接后台启动失败');
    process.exit(unavailable ? 0 : 1);
  });
}
