import { expect, it } from 'vitest';
import { agents } from './index.js';
import { codex } from './codex/index.js';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('lists local sessions without Desktop and supports custom agents', async () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-'));
  mkdirSync(join(root, 'sessions'));
  writeFileSync(
    join(root, 'sessions', 'rollout-demo.jsonl'),
    JSON.stringify({ type: 'session_meta', payload: { id: 'S', cwd: root } }) + '\n',
  );
  const a = codex(root);
  expect((await a.getSession('S')).id).toBe('S');
  const fake = { ...a, id: 'other' };
  expect(() => agents([fake, fake])).toThrow();
  expect(await agents([fake]).get('other')!.listSessions()).toHaveLength(1);
});
