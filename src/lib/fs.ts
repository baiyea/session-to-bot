import * as fs from 'node:fs';
import * as io from 'node:fs/promises';
import { nativePath, type NativePath } from './path.ts';

// Narrow the Node entry points without changing their IO behavior.
export type { Stats } from 'node:fs';
export const lstat: (path: NativePath) => Promise<fs.Stats> = io.lstat;
export const open: (path: NativePath, flags: string, mode?: number) => Promise<io.FileHandle> =
  io.open;
export const readFile: {
  (path: NativePath): Promise<Buffer>;
  (path: NativePath, encoding: 'utf8' | { encoding: 'utf8'; signal: AbortSignal }): Promise<string>;
} = io.readFile;
export const writeFile: (
  path: NativePath,
  data: string | Uint8Array,
  options: fs.WriteFileOptions,
) => Promise<void> = io.writeFile;
export const mkdir: (
  path: NativePath,
  options: fs.MakeDirectoryOptions,
) => Promise<string | undefined> = io.mkdir;
export const link: (source: NativePath, target: NativePath) => Promise<void> = io.link;
export const rm: (path: NativePath, options: fs.RmOptions) => Promise<void> = io.rm;
export const realpath = async (path: NativePath) => nativePath(await io.realpath(path));
export const mkdtemp = async (prefix: NativePath) => nativePath(await io.mkdtemp(prefix));

export const existsSync: (path: NativePath) => boolean = fs.existsSync;
export const lstatSync: (path: NativePath) => fs.Stats = fs.lstatSync;
export const mkdirSync: (path: NativePath, options: fs.MakeDirectoryOptions) => void = fs.mkdirSync;
export const chmodSync: (path: NativePath, mode: number) => void = fs.chmodSync;
export const readFileSync: {
  (path: NativePath): Buffer;
  (path: NativePath, encoding: 'utf8'): string;
} = fs.readFileSync;
export const writeFileSync: (
  path: NativePath,
  data: string | Uint8Array,
  options: fs.WriteFileOptions,
) => void = fs.writeFileSync;
export const linkSync: (source: NativePath, target: NativePath) => void = fs.linkSync;
export const unlinkSync: (path: NativePath) => void = fs.unlinkSync;
export const rmSync: (path: NativePath, options: fs.RmOptions) => void = fs.rmSync;

export const readdir = (path: NativePath) => io.readdir(path, { withFileTypes: true });
export const stat = (path: NativePath) => io.stat(path);

export const createReadStream: (path: NativePath) => fs.ReadStream = fs.createReadStream;
export const rename: (source: NativePath, target: NativePath) => Promise<void> = io.rename;

export const copyFileSync = (source: NativePath, destination: NativePath) =>
  fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
export const copyTreeSync = (source: NativePath, destination: NativePath) =>
  fs.cpSync(source, destination, {
    recursive: true,
    force: false,
    errorOnExist: true,
    verbatimSymlinks: true,
  });
export const syncPath = (path: NativePath, flags: 'r' | 'r+' = 'r') => {
  const fd = fs.openSync(path, flags);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};
export const renameSync = (source: NativePath, destination: NativePath) =>
  fs.renameSync(source, destination);
export const lstatBigSync = (path: NativePath) => fs.lstatSync(path, { bigint: true });
export const statfsBigSync = (path: NativePath) => fs.statfsSync(path, { bigint: true });
export const readDirSync = (path: NativePath) => fs.readdirSync(path, { withFileTypes: true });
export const realpathSync = (path: NativePath) => nativePath(fs.realpathSync.native(path));
