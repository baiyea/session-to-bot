import { expect, it } from 'vitest';
import { agents } from './index.js';
import { codex } from './codex/index.js';
import { claude } from './claude/index.js';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('lists local sessions without Desktop and supports custom agents', async () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-'));
  mkdirSync(join(root, 'sessions'));
  writeFileSync(
    join(root, 'sessions', 'rollout-demo.jsonl'),
    JSON.stringify({ type: 'session_meta', payload: { id: 'S', cwd: root, source: 'desktop' } }) +
      '\n',
  );
  const a = codex(root);
  expect(await a.getSession('S')).toMatchObject({ id: 'S', source: 'desktop' });
  const fake = { ...a, id: 'other' };
  expect(() => agents([fake, fake])).toThrow();
  expect(await agents([fake]).get('other')!.listSessions()).toHaveLength(1);
});
it('reports the Claude adapter source without inferring it from the agent id', async () => {
  const a = claude({
    listSessions: async () => [{ sessionId: 'known', source: 'cli' }, { sessionId: 'other' }],
  });
  expect((await a.listSessions()).map(s => s.source)).toEqual(['cli', undefined]);
  expect((await a.getSession('known')).source).toBe('cli');
});
