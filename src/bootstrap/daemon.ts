import { existsSync } from '../lib/fs.js';
import { version } from '../version.js';
import { joinNative } from '../lib/path.js';
import { createClaudeAgent } from '../agents/claude/agent.js';
import { createCodexAgent } from '../agents/codex/agent.js';
import { createDesktopQueue } from '../agents/codex/desktop-queue.js';
import { desktopExecutable } from '../agents/codex/desktop-readiness.js';
import { robotNameLookup } from '../channels/dingtalk/name.js';
import { createDingTalkProvisioner } from '../channels/dingtalk/provisioning.js';
import { controlPaths, startControlServer } from '../infrastructure/ipc/control.js';
import { assemble as createRuntime } from './registry.js';
import { BindingConflictError, openStore } from '../infrastructure/sqlite/store.js';
import { createAdminWeb } from '../infrastructure/web/web-server.js';
import { errorResponse, type ControlResponse } from '../infrastructure/ipc/control-protocol.js';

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
    if (runtime && request.command === 'status') {
      const status = await runtime.handle(request);
      if (status.ok)
        return { ok: true, data: { ...(status.data as object), protocolVersion: 1, version } };
    }
    if (runtime && request.command === 'getSessionWorkspace' && request.key.agent === 'codex') {
      const result = await runtime.handle(request);
      if (result.ok) {
        const data = result.data as { readiness?: string };
        return { ok: true, data: { ...data, desktopReadiness: data.readiness } };
      }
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
    if (existsSync(joinNative(paths.directory, 'upgrade.lock'))) throw new Error('升级尚未完成');
    const store = openStore(joinNative(paths.directory, 'bridge.sqlite'));
    const web = createAdminWeb();
    let cleanup: NodeJS.Timeout | undefined;
    closeRuntime = async () => {
      clearInterval(cleanup);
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
      weixinEnabled: process.env.SESSION_TO_BOT_WEIXIN === '1',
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
