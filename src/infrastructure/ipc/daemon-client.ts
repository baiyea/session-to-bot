import { version } from '../../version.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync } from '../../lib/fs.js';
import { joinNative } from '../../lib/path.js';
import { requestControl } from './control-client.js';
import { controlPaths, errorResponse, type ControlResponse } from './control-protocol.js';

let launching: Promise<ControlResponse> | undefined;

async function launch() {
  if (existsSync(joinNative(controlPaths().directory, 'upgrade.lock')))
    return errorResponse('maintenance', '正在安装或恢复升级，请稍后再试');
  const status = await requestControl({ command: 'status' });
  if (status.ok || status.code !== 'unavailable') return status;
  const daemon = spawn(
    process.execPath,
    [fileURLToPath(new URL('../../bootstrap/daemon.js', import.meta.url))],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  let spawnFailed = false;
  daemon.on('error', () => {
    spawnFailed = true;
  });
  daemon.unref();
  for (let attempt = 0; attempt < 40 && !spawnFailed; attempt++) {
    await delay(100);
    const response = await requestControl({ command: 'status' });
    if (response.ok || !['unavailable', 'starting'].includes(response.code)) return response;
  }
  return errorResponse('unavailable', '后台启动失败，请检查应用安装和本机数据目录权限');
}

export function ensureDaemon(): Promise<ControlResponse> {
  return (launching ??= launch()
    .then(result => {
      if (!result.ok) return result;
      const data = result.data as { protocolVersion?: number; version?: string };
      return data?.protocolVersion === 1 && data.version === version
        ? result
        : errorResponse('incompatible', '原后台版本不同，请先退出原托盘和后台。');
    })
    .finally(() => {
      launching = undefined;
    }));
}
