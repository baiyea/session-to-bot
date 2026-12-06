import { it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { openStore } from './store.js';
import { credentialStore } from './credentials.js';
import { nativePath } from '../../lib/path.js';
import { workerKey } from '../../lib/identity.js';

it.each(['valid', 'corrupt', 'future', 'missing-key'])(
  'preserves WAL data and refuses unsafe migrations (%s)',
  scenario => {
    const home = mkdtempSync(join(tmpdir(), 'migration-'));
    const file = nativePath(join(home, 'bridge.sqlite'));
    const db = new DatabaseSync(file);
    const session = { agent: 'codex', sessionId: 'same', cwd: 'original' };
    const binding = {
      id: 'b',
      robotId: 'r',
      session,
      executionMode: 'desktop-queue',
      executionRevision: 3,
    };
    try {
      db.exec(`pragma journal_mode=wal;
 CREATE TABLE robots(id TEXT PRIMARY KEY,name TEXT,account TEXT UNIQUE);
 CREATE TABLE robot_credentials(robot_id TEXT PRIMARY KEY,payload BLOB);
 CREATE TABLE session_bindings(id TEXT PRIMARY KEY,robot_id TEXT UNIQUE,agent TEXT,session_id TEXT,cwd TEXT,chat_managed INTEGER,execution_mode TEXT,execution_revision INTEGER,UNIQUE(agent,session_id));
 CREATE TABLE deliveries(id INTEGER PRIMARY KEY,robot_id TEXT,message_id TEXT,session_id TEXT,status TEXT,message TEXT,binding TEXT,updated_at INTEGER,client_user_message_id TEXT,queue_item_id TEXT,observe_until INTEGER,UNIQUE(robot_id,message_id));
 INSERT INTO session_bindings VALUES('b','r','codex','same','original',0,'desktop-queue',3);`);
      const account = createHash('sha256').update('example').digest('hex');
      db.prepare("INSERT INTO robots VALUES('r','test',?)").run(account);
      const vault = credentialStore(db, file);
      const secret = { appKey: 'example', appSecret: 'synthetic' };
      vault.write('r', secret);
      const payload = () =>
        db.prepare('SELECT hex(payload) AS value FROM robot_credentials').get()!.value;
      const before = payload();
      const deadline = Date.now() + 50000;
      const message = {
        messageId: 'm',
        chat: { robotId: 'r' },
        text: 'x',
        replyTarget: { type: 'group', id: 'c' },
      };
      db.prepare(
        "INSERT INTO deliveries VALUES(1,'r','m','same','shared_submitting',?,?,?,'correlation',NULL,?)",
      ).run(
        JSON.stringify(message),
        scenario === 'corrupt' ? '{}' : JSON.stringify(binding),
        Date.now(),
        deadline,
      );
      if (scenario === 'missing-key') rmSync(join(home, 'credentials.key'));
      if (scenario === 'future') db.exec('PRAGMA user_version=9');
      if (scenario === 'valid') {
        for (let i = 0; i < 2; i++) {
          const store = openStore(file);
          try {
            expect(store.getRobotBinding('r')).toEqual(binding);
            expect(store.pendingFor(workerKey(session))).toMatchObject({
              attemptId: 'correlation',
              binding,
              status: 'executing',
              checkpoint: { observeUntil: deadline },
            });
            expect(store.credentials.read('r')).toEqual(secret);
            expect(store.beginExecution(1, 'duplicate', {})).toBe(false);
          } finally {
            store.close();
          }
        }
      } else {
        expect(() => openStore(file)).toThrow();
        expect(db.prepare('pragma user_version').get()!.user_version).toBe(
          scenario === 'future' ? 9 : 0,
        );
        expect(db.prepare('select status from deliveries').get()!.status).toBe('shared_submitting');
        expect(db.prepare('pragma table_info(robots)').all()).toHaveLength(3);
      }
      expect(payload()).toBe(before);
    } finally {
      db.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it('enforces channel and account uniqueness together', () => {
  const s = openStore(':memory:');
  try {
    s.addRobot({ id: 'a', name: 'A', channelId: 'X' }, 'same');
    s.addRobot({ id: 'b', name: 'B', channelId: 'Y' }, 'same');
    expect(() => s.addRobot({ id: 'c', name: 'C', channelId: 'X' }, 'same')).toThrow();
    expect(s.listRobots()).toHaveLength(2);
  } finally {
    s.close();
  }
});
