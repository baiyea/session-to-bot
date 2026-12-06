import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { it, expect } from 'vitest';
import { startDaemon } from '../../bootstrap/daemon.js';
import { controlPaths } from '../ipc/control-protocol.js';
import { requestControl } from '../ipc/control-client.js';
it('blocks startup throughout interrupted maintenance', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-'));
  const paths = controlPaths(dir);
  writeFileSync(join(dir, 'upgrade.lock'), '');
  try {
    await expect(startDaemon(paths)).rejects.toThrow();
    expect(existsSync(join(dir, 'bridge.sqlite'))).toBe(false);
  } finally {
    if (existsSync(join(dir, 'bridge.sqlite'))) {
      await requestControl({ command: 'shutdown' }, paths);
      await new Promise(r => setTimeout(r, 150));
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
