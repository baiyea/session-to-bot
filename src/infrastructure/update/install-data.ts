import { copyFileSync, chmodSync, rmSync } from '../../lib/fs.js';
import { joinNative, nativeParent, type NativePath } from '../../lib/path.js';
import { DatabaseSync, backup } from 'node:sqlite';
import {
  atomicFile,
  fileDigest,
  fileInfo,
  mkdirPrivate,
  readRegular,
  replaceName,
  requireSpace,
  syncDirectory,
  syncFile,
} from './install-files.js';

const database = 'bridge.sqlite';
const keys = ['credentials.key', 'control.key'] as const;
const names = [database, ...keys] as const;

function verifyDatabase(path: NativePath) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (
      db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      throw new Error('机器人数据库备份未通过完整性检查');
    const hasCredentials = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'robot_credentials'")
      .get();
    if (
      hasCredentials &&
      db.prepare('SELECT 1 FROM robot_credentials LIMIT 1').get() &&
      !fileInfo(joinNative(nativeParent(path), 'credentials.key'))
    )
      throw new Error('数据库已有机器人凭据但缺少配对密钥');
  } finally {
    db.close();
  }
}

function dataSize(directory: NativePath) {
  return [...names, 'bridge.sqlite-wal', 'bridge.sqlite-shm', 'bridge.sqlite-journal'].reduce(
    (size, name) => {
      const current = fileInfo(joinNative(directory, name));
      if (current && !current.isFile()) throw new Error('机器人数据文件类型不安全：' + name);
      return size + (current?.size ?? 0n);
    },
    0n,
  );
}

export async function backupData(source: NativePath, snapshot: NativePath) {
  requireSpace(source, dataSize(source) + 8n * 1024n ** 2n);
  requireSpace(nativeParent(snapshot), dataSize(source) + 8n * 1024n ** 2n);
  mkdirPrivate(snapshot);
  for (const key of keys) {
    if (!fileInfo(joinNative(source, key))) continue;
    const value = readRegular(joinNative(source, key), 64);
    if (key === 'credentials.key' ? value.length !== 32 : !/^[0-9a-f]{64}$/.test(value.toString()))
      throw new Error('机器人数据密钥格式无效：' + key);
    atomicFile(joinNative(snapshot, key), value);
  }
  const original = joinNative(source, database);
  const saved = joinNative(snapshot, database);
  if (fileInfo(original)) {
    const db = new DatabaseSync(original, { readOnly: true });
    try {
      await backup(db, saved);
    } finally {
      db.close();
    }
    if (process.platform !== 'win32') chmodSync(saved, 0o600);
    verifyDatabase(saved);
    syncFile(saved);
  }
  const hashes: Record<string, string> = {};
  for (const name of names) {
    const path = joinNative(snapshot, name);
    if (fileInfo(path)) hashes[name] = await fileDigest(path);
  }
  atomicFile(joinNative(snapshot, 'manifest.json'), JSON.stringify(hashes));
}

export async function restoreData(destination: NativePath, snapshot: NativePath) {
  const hashes = JSON.parse(
    readRegular(joinNative(snapshot, 'manifest.json')).toString(),
  ) as Record<string, string>;
  dataSize(destination);
  for (const name of names) {
    const source = joinNative(snapshot, name);
    const recorded = hashes[name];
    const actual = fileInfo(source) ? await fileDigest(source) : undefined;
    if (recorded !== actual) throw new Error('机器人数据备份已变化：' + source);
  }
  for (const suffix of ['-wal', '-shm', '-journal'])
    rmSync(joinNative(destination, database + suffix), { force: true });
  for (const name of names) {
    const target = joinNative(destination, name);
    if (!hashes[name]) {
      rmSync(target, { force: true });
      continue;
    }
    const temporary = joinNative(destination, '.' + name + '.restore');
    rmSync(temporary, { force: true });
    copyFileSync(joinNative(snapshot, name), temporary);
    syncFile(temporary);
    replaceName(temporary, target);
  }
  syncDirectory(destination);
}
