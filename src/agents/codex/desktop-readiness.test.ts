import { expect, it } from 'vitest';
import { macWriter } from './desktop-readiness.js';

const root = '/Volumes/Other Drive/ChatGPT.app/Contents';
function probe(pid: string, parentTime = '01', signature = true) {
  return async (bin: string, args: string[]) => {
    if (bin.endsWith('lsof')) return pid;
    if (bin.endsWith('codesign')) {
      if (!signature) throw new Error('bad signature');
      return '';
    }
    return args.includes('42')
      ? '501 41 Wed Dec  2 01:02:02 2026 ' +
          root +
          '/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
      : '501 1 Wed Dec  2 01:02:' + parentTime + ' 2026 ' + root + '/MacOS/ChatGPT';
  };
}
it('resolves the signed process path on a different volume without a policy file', async () => {
  expect(await macWriter('/lock', 501, probe('42'))).toMatchObject({
    executable: root + '/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
  });
});
it('rejects multiple writers, PID reuse, different user and invalid signature', async () => {
  for (const cmd of [probe('42\n43'), probe('42', '03'), probe('42', '01', false)])
    expect(await macWriter('/lock', 501, cmd)).toBe('unsupported');
  expect(await macWriter('/lock', 502, probe('42'))).toBe('unsupported');
  expect(await macWriter('/lock', 501, probe(''))).toBe('not_loaded');
});
