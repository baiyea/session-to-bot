import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('loads the three Feishu exports from the source entry', async () => {
  const sdk = await import('../src/channels/feishu/sdk.js');
  expect(Object.keys(sdk).sort()).toEqual(['EventDispatcher', 'WSClient', 'registerApp']);
  for (const value of Object.values(sdk)) expect(value).toBeTypeOf('function');
});

it('ships a standalone Feishu module without the generated API client, with licenses', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feishu-bundle-'));
  try {
    execFileSync(process.execPath, ['scripts/bundle-feishu.ts', dir]);
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    const verify = () =>
      execFileSync(
        process.execPath,
        [join(process.cwd(), 'scripts/verification/feishu-sdk.mjs'), dir],
        {
          cwd: dir,
          encoding: 'utf8',
          stdio: 'pipe',
        },
      );
    expect(verify()).toContain('Offline Feishu SDK OK');
    const bundle = readFileSync(join(dir, 'sdk.js'), 'utf8');
    expect(bundle.includes('/open-apis/bitable/v1/apps')).toBe(false);
    const licenses = readFileSync(join(dir, 'LICENSES.txt'), 'utf8');
    for (const name of ['@larksuiteoapi/node-sdk', 'ws', 'protobufjs']) {
      expect(licenses).toContain(name + '@');
      expect(licenses).toContain(
        readFileSync(join('node_modules', name, 'LICENSE'), 'utf8').trim(),
      );
    }
    const entry = join(dir, 'sdk.js');
    rmSync(entry);
    expect(verify).toThrow(/ENOENT/);
    writeFileSync(entry, "import '@larksuiteoapi/node-sdk'");
    expect(verify).toThrow(/External module/);
    writeFileSync(entry, "fetch('https://example.invalid')");
    expect(verify).toThrow(/Network access/);
    rmSync(join(dir, 'LICENSES.txt'));
    expect(verify).toThrow(/ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
