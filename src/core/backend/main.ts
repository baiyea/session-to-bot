import { channels as registeredChannels } from '../../channels/index.js';
import { agents as registeredAgents } from '../../agents/index.js';
import { createAdminWeb } from '../../web/server/launcher.js';
import { version } from '../../version.js';
import { openConfig } from './storage/config.js';
import { messages } from './storage/messages.js';
import { robots } from './robots.js';
import { bindings } from './bind.js';
import { bridge } from './bridge.js';
import { controlPaths } from './ipc/client.js';
import { dispatcher, startControlServer, maintenanceGuard } from './ipc/server.js';
export async function startDaemon(
  paths = controlPaths(),
  channels = registeredChannels(),
  agents = registeredAgents(),
  web = createAdminWeb(),
) {
  const candidate = process.env.SESSION_TO_BOT_UPGRADE_TOKEN;
  delete process.env.SESSION_TO_BOT_UPGRADE_TOKEN;
  const { standby, ownsLock, checkStartup } = maintenanceGuard(paths, candidate);
  checkStartup();
  const store = await openConfig(paths.directory, undefined, standby);
  // The helper can acquire the maintenance lock while the data writer is opening.
  try {
    checkStartup();
  } catch (error) {
    await store.close();
    throw error;
  }
  const history = messages(store.root);
  let active = 0;
  async function track<T>(operation: () => Promise<T>) {
    active++;
    try {
      return await operation();
    } finally {
      active--;
    }
  }
  const receive = bridge(agents, row => track(() => history.appendMessage(row)));
  const registry = robots(store, channels, (s, e) => {
    void track(() => receive(s, e)).catch(() => console.error('bridge_failed'));
  });
  const links = bindings(store, channels, agents, registry.sync);
  let closing: Promise<void> | undefined;
  function shutdown() {
    return (closing ??= (async () => {
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      await server.close();
      await registry.setRunning(false);
      await web.close();
      await store.close();
    })());
  }
  const handle = dispatcher({
    registry,
    links,
    history,
    store,
    channels,
    agents,
    web,
    shutdown,
    version,
    standby,
    ownsLock,
    busy: () => active > 0,
  });
  const server = await startControlServer(handle, paths).catch(async e => {
    await store.close();
    throw e;
  });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return { shutdown };
}
if (import.meta.main)
  void startDaemon().catch(() => {
    console.error('后台无法启动，请检查数据目录和配置文件', controlPaths().directory);
    process.exitCode = 1;
  });
