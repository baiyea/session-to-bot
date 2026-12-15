import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, writeFileSync } from '../../lib/fs.js';
import { joinNative, nativeParent, type NativePath } from '../../lib/path.js';
import type { DatabaseSync } from 'node:sqlite';

import type { Payload } from '../../core/ports.js';

export function credentialStore(db: DatabaseSync, path: NativePath | ':memory:') {
  const file =
    path === ':memory:' ? randomBytes(32) : joinNative(nativeParent(path), 'credentials.key');
  function key() {
    if (Buffer.isBuffer(file)) return file;
    if (!existsSync(file)) {
      if (db.prepare('SELECT 1 FROM robot_credentials LIMIT 1').get())
        throw new Error('缺少 credentials.key，请恢复原文件');
      writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true });
    }
    const stat = lstatSync(file);
    if (
      !stat.isFile() ||
      stat.size !== 32 ||
      (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
    ) {
      throw new Error('credentials.key 无效或权限过宽');
    }
    return readFileSync(file);
  }
  function read(robotId: string): Payload | null {
    const row = db.prepare('SELECT payload FROM robot_credentials WHERE robot_id = ?').get(robotId);
    if (!row) return null;
    const data = row.payload as Uint8Array;
    const cipher = createDecipheriv('aes-256-gcm', key(), data.subarray(0, 12), {
      authTagLength: 16,
    });
    cipher.setAAD(Buffer.from(robotId));
    cipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString());
  }
  function write(robotId: string, credentials: Payload) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(), nonce);
    cipher.setAAD(Buffer.from(robotId));
    const ciphertext = cipher.update(JSON.stringify(credentials));
    const tail = cipher.final();
    db.prepare(
      'INSERT INTO robot_credentials (robot_id,payload) VALUES (?,?) ON CONFLICT(robot_id) DO UPDATE SET payload=excluded.payload',
    ).run(robotId, Buffer.concat([nonce, cipher.getAuthTag(), ciphertext, tail]));
  }
  return {
    verify() {
      if (Buffer.isBuffer(file) || existsSync(file)) key();
      for (const { robot_id } of db.prepare('SELECT robot_id FROM robot_credentials').iterate())
        read(String(robot_id));
    },
    read,
    write,
    async get(id: string) {
      return read(id);
    },
    async set(id: string, data: Payload) {
      write(id, data);
    },
    async delete(robotId: string) {
      db.prepare('DELETE FROM robot_credentials WHERE robot_id = ?').run(robotId);
    },
  };
}

export type CredentialStore = ReturnType<typeof credentialStore>;
