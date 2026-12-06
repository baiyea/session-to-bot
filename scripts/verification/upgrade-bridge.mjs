import { DatabaseSync, backup } from 'node:sqlite';
import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  copyFileSync,
  constants,
  unlinkSync,
  statSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { openStore } from '../../dist/infrastructure/sqlite/store.js';
import { requestControl } from '../../dist/infrastructure/ipc/control-client.js';
import { controlPaths } from '../../dist/infrastructure/ipc/control-protocol.js';

const [action, directory, installer] = process.argv.slice(2);
const paths = controlPaths();
const home = paths.directory;
const live = join(home, 'bridge.sqlite');
const marker = join(home, 'upgrade.lock');
const hash = b => createHash('sha256').update(b).digest('hex');
const digest = f => hash(readFileSync(f));
const save = (path, value) =>
  writeFileSync(path, JSON.stringify(value), { flag: 'wx', flush: true, mode: 0o600 });
const clone = (from, to) => copyFileSync(from, to, constants.COPYFILE_EXCL);
const tables = [
  'robots',
  'robot_credentials',
  'chats',
  'senders',
  'bindings',
  'deliveries',
  'session_bindings',
  'pending_registrations',
  'registration_directories',
  'robot_messages',
  'sqlite_sequence',
];
function inspect(file, prior) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('BEGIN');
    assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('pragma foreign_key_check').get(), undefined);
    const result = {
      version: db.prepare('pragma user_version').get().user_version,
      states: db.prepare('SELECT status,count(*) AS n FROM deliveries GROUP BY status').all(),
      tables: {},
    };
    for (const table of tables) {
      const columns =
        prior?.tables[table].columns ??
        db
          .prepare('pragma table_info(' + table + ')')
          .all()
          .map(c => c.name);
      assert(columns.length && columns.every(c => /^[a-z_]+$/.test(c)));
      const rows = db
        .prepare('SELECT ' + columns.join(',') + ' FROM ' + table)
        .all()
        .map(row => hash(JSON.stringify(row)))
        .sort();
      result.tables[table] = { columns, n: rows.length, digest: hash(rows.join('\n')) };
    }
    if (result.version === 1)
      assert(!db.prepare("SELECT 1 FROM robots WHERE channel_id!='dingtalk'").get());
    return result;
  } finally {
    db.close();
  }
}
function print(info) {
  console.log(
    JSON.stringify({
      version: info.version,
      states: info.states,
      counts: Object.fromEntries(tables.map(t => [t, info.tables[t].n])),
    }),
  );
}
async function stopped() {
  const response = await requestControl({ command: 'status' }, paths);
  assert(!response.ok && response.code === 'unavailable', 'Daemon still reachable');
}
function noWal(file) {
  for (const suffix of ['-wal', '-journal'])
    assert(
      !existsSync(file + suffix) || statSync(file + suffix).size === 0,
      'Outstanding SQLite journal',
    );
}
async function main() {
  if (action === 'inspect') {
    print(inspect(live));
    return;
  }
  assert(directory);
  const dir = resolve(directory),
    candidate = join(dir, 'bridge.sqlite'),
    old = join(dir, 'before.sqlite'),
    manifest = join(dir, 'verified.json');
  if (action === 'stage' || action === 'rehearse') {
    if (action === 'stage') {
      await stopped();
      assert(installer);
      save(marker, { dir, installer: digest(installer) });
    }
    mkdirSync(dir, { mode: 0o700 });
    const db = new DatabaseSync(live, { readOnly: true });
    try {
      await backup(db, old);
    } finally {
      db.close();
    }
    const before = inspect(old);
    assert.equal(before.version, 0);
    // Strict Windows upgrade gate: unresolved states require separate recovery.
    assert(
      before.states.every(x =>
        [
          'completed',
          'ignored',
          'expired',
          'withdrawn',
          'failed',
          'binding_changed',
          'not_loaded',
          'busy',
          'unsupported',
        ].includes(x.status),
      ),
      'Outstanding deliveries: postpone cutover',
    );
    for (const key of ['credentials.key', 'control.key']) clone(join(home, key), join(dir, key));
    clone(old, candidate);
    openStore(candidate).close();
    const after = inspect(candidate, before);
    assert.equal(after.version, 1);
    assert.deepEqual(after.tables, before.tables);
    assert.deepEqual(after.states, before.states);
    noWal(candidate);
    save(manifest, {
      before,
      old: digest(old),
      candidate: digest(candidate),
      keys: ['credentials.key', 'control.key'].map(k => [k, digest(join(dir, k))]),
      action,
    });
    print(after);
    return;
  }
  assert(['verify', 'activate'].includes(action));
  await stopped();
  const m = JSON.parse(readFileSync(manifest)),
    guard = JSON.parse(readFileSync(marker));
  assert.equal(m.action, 'stage');
  assert.equal(guard.dir, dir);
  assert.equal(digest(installer), guard.installer);
  assert.equal(digest(old), m.old);
  assert.equal(digest(candidate), m.candidate);
  for (const [k, h] of m.keys) {
    assert.equal(digest(join(home, k)), h);
    assert.equal(digest(join(dir, k)), h);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(inspect(live))), m.before);
  noWal(live);
  if (action === 'verify') {
    console.log('Verified offline');
    return;
  }
  // Closed handles only. A crash leaves the maintenance lock in place.
  for (const ext of ['-wal', '-shm'])
    if (existsSync(live + ext)) renameSync(live + ext, join(dir, 'previous' + ext));
  const next = join(home, 'bridge.next.sqlite');
  clone(candidate, next);
  save(join(dir, 'replacing.json'), { candidate: m.candidate, installer: guard.installer });
  renameSync(next, live);
  assert.equal(digest(live), m.candidate);
  const after = inspect(live, m.before);
  assert.deepEqual(after.tables, m.before.tables);
  save(join(dir, 'activated.json'), { time: Date.now(), candidate: m.candidate });
  unlinkSync(marker);
  print(after);
}
await main();
