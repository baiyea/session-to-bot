import { expect, it } from 'vitest';
import { readRobotName } from './name.js';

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
