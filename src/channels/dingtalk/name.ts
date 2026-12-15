import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { joinNative, nativePath, type NativePath } from './path.js';

const exec = promisify(execFile);

// Only locally authored messages of this type may be shown on the management page.
export class NameLookupError extends Error {}

export function windowsDws(path = process.env.PATH ?? '', exists = existsSync) {
  for (const entry of path.split(';')) {
    let root: NativePath;
    try {
      root = nativePath(entry.replace(/^"(.*)"$/, '$1'));
    } catch {
      continue;
    }
    const direct = joinNative(root, 'dws.exe');
    if (exists(direct)) return direct;
    if (!exists(joinNative(root, 'dws.cmd'))) continue;
    const bundled = joinNative(root, 'node_modules', 'dingtalk-workspace-cli', 'vendor', 'dws.exe');
    if (exists(bundled)) return bundled;
  }
  throw new NameLookupError('找不到 dws.exe。请安装 DWS，将安装目录加入 PATH 后重启托盘。');
}

type Failure = { code?: string; killed?: boolean; stdout?: string; stderr?: string };

export function dwsFailure(error: Failure, stage: string) {
  if (error.code === 'ENOENT') return new NameLookupError('找不到 DWS，请检查安装目录和 PATH。');
  if (error.killed) return new NameLookupError('查询' + stage + '超时，请检查网络后重试。');
  for (const output of [error.stdout, error.stderr]) {
    if (!output) continue;
    try {
      const detail = JSON.parse(output)?.error;
      const code = String(detail?.upstream_code);
      if (code === '40000')
        return new NameLookupError(
          '查询' + stage + '失败（40000）。请核对 DWS 登录组织和应用读取权限。',
        );
      if (detail?.type === 'auth') return new NameLookupError('DWS 登录失效或未授权，请重新登录。');
      if (/^\d{1,8}$/.test(code))
        return new NameLookupError('钉钉查询' + stage + '失败（' + code + '），请核对应用权限。');
    } catch {
      // Raw stderr can include command arguments and tokens.
    }
  }
  return new NameLookupError('DWS 无法读取' + stage + '，请检查登录账号、应用权限和网络。');
}

async function lookupProfile(directory: NativePath, appKey: string) {
  const file = joinNative(directory, 'dws-profiles.json');
  try {
    const profiles = JSON.parse(await readFile(file, 'utf8'));
    if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) throw new Error();
    const profile = profiles[createHash('sha256').update(appKey).digest('hex')];
    if (profile !== undefined) {
      if (typeof profile !== 'string' || !profile.trim() || /\p{Cc}/u.test(profile))
        throw new Error();
      return profile;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new NameLookupError('无法读取组织配置，请检查数据目录中的 dws-profiles.json。');
  }
  return process.env.SESSION_TO_BOT_DWS_PROFILE;
}

export function robotNameLookup(directory: NativePath) {
  return async (appKey: string, signal: AbortSignal) => {
    const profile = await lookupProfile(directory, appKey);
    const file = process.platform === 'win32' ? windowsDws() : 'dws';
    const prefix = profile ? ['--profile', profile] : [];
    return readRobotName(appKey, signal, async args => {
      const stage = args[0] === 'robot' ? '机器人配置' : '应用详情';
      const { stdout } = await exec(file, [...prefix, 'dev', 'app', ...args, '--format', 'json'], {
        signal,
        timeout: 30_000,
        windowsHide: true,
      }).catch(error => {
        throw dwsFailure(error, stage);
      });
      let result;
      try {
        result = JSON.parse(stdout);
      } catch {
        throw new NameLookupError('DWS 返回的' + stage + '格式无效，请检查 DWS 版本。');
      }
      if (result?.ok !== true || !result.data) throw dwsFailure({ stdout }, stage);
      return result.data;
    });
  };
}

type Query = (args: string[], signal: AbortSignal) => Promise<Record<string, unknown>>;

export async function readRobotName(appKey: string, signal: AbortSignal, get: Query) {
  const app = await get(['get', '--app-key', appKey], signal);
  const id = app.unifiedAppId;
  if (app.appKey !== appKey || typeof id !== 'string' || !id.trim()) return;
  const robot = await get(['robot', 'get', '--unified-app-id', id], signal);
  if (robot.configured !== true || robot.unifiedAppId !== id || robot.robotCode !== appKey) return;
  const name = typeof robot.name === 'string' ? robot.name.trim() : '';
  if (name && name.length <= 80 && !/\p{Cc}/u.test(name)) return name;
}
