import { expect, it, vi } from 'vitest';
import { credentials, developerIdentity, submit, finish } from '../scripts/notarize-mac.ts';

const env = {
  APPLE_ID: 'test@example.invalid',
  APPLE_TEAM_ID: 'ABCD123456',
  APPLE_APP_SPECIFIC_PASSWORD: 'secret-fixture',
};
const id = '12345678-1234-1234-1234-123456789012';
const hash = 'A'.repeat(40);
const line = `  1) ${hash} "Developer ID Application: Example (${env.APPLE_TEAM_ID})"`;

it('requires the correct team and a unique Developer ID Application signing identity', () => {
  expect(developerIdentity(line, env.APPLE_TEAM_ID)).toBe(hash);
  for (const list of [
    '',
    line.replace('Application', 'Installer'),
    line.replace('Developer ID Application', 'Apple Development'),
    line.replace('ABCD', 'WXYZ'),
    line + '\n' + line.replace(hash, 'B'.repeat(40)),
  ]) {
    expect(() => developerIdentity(list, env.APPLE_TEAM_ID)).toThrow(/Developer ID Application/);
  }
  expect(() => credentials({ ...env, APPLE_ID: '' })).toThrow(/APPLE_ID/);
  expect(() => credentials({ ...env, APPLE_APP_SPECIFIC_PASSWORD: 'one\ntwo' })).toThrow(
    /APPLE_APP_SPECIFIC_PASSWORD/,
  );
  const other = 'B'.repeat(40);
  expect(
    developerIdentity(
      line + '\n' + line.replace(hash, other),
      env.APPLE_TEAM_ID,
      other.toLowerCase(),
    ),
  ).toBe(other);
});

it('sends the app password only over stdin and validates the returned submission ID', () => {
  const run = vi.fn(() => JSON.stringify({ id }));
  expect(submit('test.dmg', env, run)).toBe(id);
  expect(run).toHaveBeenCalledWith(
    '/usr/bin/xcrun',
    expect.arrayContaining(['notarytool', 'submit', 'test.dmg']),
    'secret-fixture\n',
  );
  expect(JSON.stringify(run.mock.calls[0].slice(0, 2))).not.toContain('secret-fixture');
  expect(() => submit('test.dmg', env, () => '{}')).toThrow();
  expect(() => submit('test.dmg', env, () => 'unexpected secret-fixture')).toThrow(
    /^无法解析 Apple 公证结果$/,
  );
});

it('stops on a mismatched submission or failed ticket validation', () => {
  const mismatch = vi.fn(() => JSON.stringify({ id: 'other', status: 'Accepted' }));
  expect(() => finish('test.dmg', id, env, mismatch)).toThrow();
  expect(mismatch).toHaveBeenCalledOnce();
  const invalid = vi.fn((_file: string, args: string[]) => {
    if (args.includes('validate')) throw Error('Invalid ticket');
    return JSON.stringify({ id, status: 'Accepted' });
  });
  expect(() => finish('test.dmg', id, env, invalid)).toThrow('Invalid ticket');
  expect(invalid).toHaveBeenCalledTimes(3);
});

it('only staples an accepted submission, then verifies the ticket, image and Gatekeeper policy', () => {
  const calls: string[][] = [];
  finish('test.dmg', id, env, (tool, args) => {
    calls.push([tool, ...args]);
    return JSON.stringify({ id, status: 'Accepted' });
  });
  expect(calls.slice(1).map(call => call.slice(0, 3))).toEqual([
    ['/usr/bin/xcrun', 'stapler', 'staple'],
    ['/usr/bin/xcrun', 'stapler', 'validate'],
    ['/usr/bin/hdiutil', 'verify', 'test.dmg'],
    ['/usr/sbin/spctl', '--assess', '--type'],
  ]);
  for (const status of ['Invalid', 'In Progress', 'Rejected', '']) {
    const run = vi.fn(() => JSON.stringify({ id, status }));
    expect(() => finish('test.dmg', id, env, run)).toThrow();
    expect(run).toHaveBeenCalledOnce();
  }
});
