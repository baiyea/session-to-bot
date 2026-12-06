import { mkdtempSync, readFileSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { nativePath } from '../../lib/path.js';
import { openStore } from './store.js';

const pair = { appKey: 'demo-client-123', appSecret: 'demo-secret-456' };
let home: string;
function setup() {
  home = mkdtempSync(join(tmpdir(), 'stb-secrets-'));
  return nativePath(join(home, 'bridge.sqlite'));
}
afterEach(() => rmSync(home, { recursive: true, force: true }));

it('stores encrypted credentials separately, including pending registrations, across restarts', async () => {
  const path = setup();
  let store = openStore(path);
  try {
    expect(await store.credentials.get('pending')).toBeNull();
    await store.credentials.set('pending', pair);
    for (const file of [path, path + '-wal']) {
      for (const value of Object.values(pair))
        expect(readFileSync(file).includes(value)).toBe(false);
    }
    if (process.platform !== 'win32') {
      for (const file of [path, join(home, 'credentials.key')])
        expect(statSync(file).mode & 0o077).toBe(0);
    }
    store.close();
    store = openStore(path);
    expect(await store.credentials.get('pending')).toEqual(pair);
    await store.credentials.set('pending', { ...pair, appSecret: 'updated' });
    expect((await store.credentials.get('pending'))?.appSecret).toBe('updated');
    await store.credentials.delete('pending');
    expect(await store.credentials.get('pending')).toBeNull();
  } finally {
    store.close();
  }
});

it('rejects swapped records and never regenerates a missing key over existing credentials', async () => {
  const path = setup();
  const store = openStore(path);
  const db = new DatabaseSync(path);
  try {
    await store.credentials.set('first', pair);
    db.exec("UPDATE robot_credentials SET robot_id='second' WHERE robot_id='first'");
    await expect(store.credentials.get('second')).rejects.toThrow();
    unlinkSync(join(home, 'credentials.key'));
    await expect(store.credentials.set('third', pair)).rejects.toThrow();
    expect(db.prepare('SELECT count(*) AS n FROM robot_credentials').get()?.n).toBe(1);
  } finally {
    db.close();
    store.close();
  }
});
