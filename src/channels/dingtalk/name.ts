import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function query(args: string[], signal: AbortSignal): Promise<Record<string, unknown>> {
  const profile = process.env.SESSION_TO_BOT_DWS_PROFILE;
  if (profile) args.push('--profile', profile);
  const { stdout } = await exec('dws', ['dev', 'app', ...args, '--format', 'json'], {
    signal,
    timeout: 30_000,
    windowsHide: true,
  });
  const result = JSON.parse(stdout);
  if (result?.ok !== true || !result.data) throw new Error('无法核对钉钉机器人名称');
  return result.data;
}

export async function readRobotName(appKey: string, signal: AbortSignal, get = query) {
  const app = await get(['get', '--app-key', appKey], signal);
  const id = app.unifiedAppId;
  if (app.appKey !== appKey || typeof id !== 'string' || !id.trim()) return;
  const robot = await get(['robot', 'get', '--unified-app-id', id], signal);
  if (robot.configured !== true || robot.unifiedAppId !== id || robot.robotCode !== appKey) return;
  const name = typeof robot.name === 'string' ? robot.name.trim() : '';
  if (name && name.length <= 80 && !/\p{Cc}/u.test(name)) return name;
}
