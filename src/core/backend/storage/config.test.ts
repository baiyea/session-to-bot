import { it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openConfig } from './config.js';
const home = () => mkdtempSync(join(tmpdir(), 'stb-'));
it('only one process writes', async () => {
  const root = home();
  const children = [1, 2].map(() =>
    spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import {openConfig} from './src/core/backend/storage/config.ts';try{await openConfig(process.env.ROOT);console.log('won')}catch(e){console.log(e.code)}`,
      ],
      { env: { ...process.env, ROOT: root } },
    ),
  );
  try {
    expect(
      (
        await Promise.all(
          children.map(
            p =>
              new Promise<string>((resolve, reject) => {
                p.stdout.once('data', b => resolve(String(b).trim()));
                p.stderr.once('data', reject);
              }),
          ),
        )
      ).sort(),
    ).toEqual(['locked', 'won']);
  } finally {
    for (const p of children) p.kill();
  }
}, 15000);
it.each(['flush', 'replace'])('publishes only after %s', async phase => {
  const root = home();
  let fail = false;
  const db = await openConfig(root, step => {
    if (fail && step === phase) throw Error('io');
  });
  try {
    await Promise.all(
      [1, 2].map(i =>
        db.updateConfig(c => {
          c.channelState[i] = i;
        }),
      ),
    );
    const original = readFileSync(db.file, 'utf8');
    fail = true;
    await expect(
      db.updateConfig(c => {
        c.channelState = {};
      }),
    ).rejects.toThrow();
    expect(db.readConfig().channelState).toEqual({ '1': 1, '2': 2 });
    expect(readFileSync(db.file, 'utf8')).toBe(original);
  } finally {
    await db.close();
  }
  writeFileSync(db.file, '{');
  await expect(openConfig(root)).rejects.toThrow(db.file);
  expect(readFileSync(db.file, 'utf8')).toBe('{');
});
