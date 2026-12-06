import { expect, it } from 'vitest';
import { dwsFailure, readRobotName, windowsDws } from './name.js';
import { join, resolve } from 'node:path';

it('finds native and npm DWS in absolute PATH entries, without running shell wrappers', () => {
  const root = resolve('npm tools');
  const exe = join(root, 'node_modules', 'dingtalk-workspace-cli', 'vendor', 'dws.exe');
  const native = join(root, 'dws.exe');
  const paths = new Set([exe, join(root, 'dws.cmd')]);
  const find = () => windowsDws('.;;"' + root + '"', path => paths.has(path));
  expect(find()).toBe(exe);
  paths.add(native);
  expect(find()).toBe(native);
  expect(() => windowsDws('.;;', () => true)).toThrow(/dws.exe/);
});

it('reports the failed lookup stage and 40000 without disclosing raw DWS output', () => {
  const stderr = JSON.stringify({ error: { upstream_code: '40000', message: 'private' } });
  const reason = dwsFailure({ stderr }, '应用详情').message;
  expect(reason).toMatch(/应用详情.*40000.*组织/);
  expect(reason).not.toContain('private');
  expect(dwsFailure({ killed: true }, '机器人配置').message).toContain('超时');
});

it('accepts only a configured robot for the exact app, never the application name', async () => {
  const app = { appKey: 'ding', unifiedAppId: 'id', name: '应用名' };
  const robot = { robotCode: 'ding', unifiedAppId: 'id', configured: true, name: '机器人' };
  const lookup = (a: object, r: object) =>
    readRobotName('ding', AbortSignal.timeout(1000), async args =>
      args.includes('robot') ? { ...robot, ...r } : { ...app, ...a },
    );
  expect(await lookup({}, {})).toBe('机器人');
  expect(await lookup({ appKey: 'wrong' }, {})).toBeUndefined();
  for (const invalid of [
    { robotCode: 'wrong' },
    { unifiedAppId: 'wrong' },
    { configured: false },
    { name: ' ' },
  ])
    expect(await lookup({}, invalid)).toBeUndefined();
});
