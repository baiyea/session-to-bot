import { createHash, randomBytes } from 'node:crypto';
import {
  createReadStream,
  linkSync,
  lstatBigSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsBigSync,
  syncPath,
  writeFileSync,
} from '../../lib/fs.js';
import { joinNative, nativeName, nativeParent, type NativePath } from '../../lib/path.js';

import { moveWithWriteThrough } from './install-windows.js';

export function fileInfo(path: NativePath) {
  try {
    return lstatBigSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function readRegular(path: NativePath, limit = 256 * 1024) {
  const info = fileInfo(path);
  if (!info?.isFile() || info.size > BigInt(limit))
    throw new Error('更新文件类型或大小无效：' + path);
  return readFileSync(path);
}

export function mkdirPrivate(directory: NativePath) {
  mkdirSync(directory, { mode: 0o700 });
}

export function checkPrivate(directory: NativePath) {
  const info = fileInfo(directory);
  if (
    !info?.isDirectory() ||
    (process.getuid && (info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n) !== 0n))
  )
    throw new Error('更新目录必须仅当前用户可访问：' + directory);
}

export function syncDirectory(directory: NativePath) {
  if (process.platform === 'win32') return; // Windows does not expose directory handles to Node.
  syncPath(directory);
}

export function atomicFile(path: NativePath, data: string | Uint8Array, exclusive = false) {
  const temp = joinNative(
    nativeParent(path),
    nativeName(path) + '.' + randomBytes(8).toString('hex') + '.tmp',
  );
  try {
    writeFileSync(temp, data, { flag: 'wx', flush: true, mode: 0o600 });
    if (!exclusive) replaceName(temp, path);
    else if (process.platform === 'win32') moveWithWriteThrough(temp, path, false);
    else {
      linkSync(temp, path);
      syncDirectory(nativeParent(path));
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

export function replaceName(source: NativePath, target: NativePath) {
  if (process.platform === 'win32') moveWithWriteThrough(source, target, true);
  else renameSync(source, target);
  syncDirectory(nativeParent(source));
  if (nativeParent(source) !== nativeParent(target)) syncDirectory(nativeParent(target));
}

export function syncFile(path: NativePath) {
  syncPath(path, process.platform === 'win32' ? 'r+' : 'r');
}

export function requireSpace(path: NativePath, bytes: bigint) {
  const stats = statfsBigSync(path);
  if (stats.bsize * stats.bavail < bytes) throw new Error('安装或备份所需磁盘空间不足：' + path);
}

export async function fileDigest(path: NativePath, expectedSize?: number) {
  const info = fileInfo(path);
  if (!info?.isFile() || (expectedSize !== undefined && info.size !== BigInt(expectedSize)))
    throw new Error('更新文件类型或大小无效：' + path);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
