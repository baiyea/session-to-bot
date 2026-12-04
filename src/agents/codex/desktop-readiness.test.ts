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

const helper =
  root +
  '/Frameworks/Codex Framework.framework/Versions/158.0.8127.89/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)';
const desktop = root + '/MacOS/ChatGPT';
const executable = root + '/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

function aperitif(parent = helper, main = desktop, unsigned = '', mainTime = '00') {
  const direct = probe('42');
  return async (bin: string, args: string[]) => {
    if (bin.endsWith('codesign') && args.includes(unsigned)) throw new Error('bad signature');
    if (args.includes('-Aww')) return '42 ' + executable;
    if (args.includes('41')) return '501 40 Wed Dec  2 01:02:01 2026 ' + parent;
    if (args.includes('40')) return '501 1 Wed Dec  2 01:02:' + mainTime + ' 2026 ' + main;
    return direct(bin, args);
  };
}

it('recognizes the signed Aperitif chain for both session discovery and delivery', async () => {
  const writer = await macWriter('/lock', 501, aperitif());
  expect(writer).toMatchObject({ executable });
  expect(await macWriter(undefined, 501, aperitif())).toEqual(writer);
  expect(await macWriter('/lock', 501, aperitif(helper, desktop, '', '01'))).not.toEqual(writer);
});

it('rejects unknown helpers, mixed bundles, reused PIDs and unsigned links', async () => {
  for (const cmd of [
    aperitif(helper.replaceAll('Aperitif', 'Other')),
    aperitif(helper.replace(root, '/Applications/Other.app/Contents')),
    aperitif(helper, desktop.replace(root, '/Applications/Other.app/Contents')),
    aperitif(helper, desktop, '', '02'),
    ...[desktop, helper, executable].map(file => aperitif(helper, desktop, file)),
  ])
    expect(await macWriter('/lock', 501, cmd)).toBe('unsupported');
});
