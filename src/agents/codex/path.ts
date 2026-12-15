import native, { posix } from 'node:path';
import { qualified, strictChild } from './path-rules.ts';

declare const dialect: unique symbol;
export type NativePath = string & { readonly [dialect]: 'native' };
export type PosixPath = string & { readonly [dialect]: 'posix' };
// Plain input only. A branded path cannot be rebranded or used as a join component.
type Input = string & { readonly [dialect]?: never };

export function nativePath(value: Input): NativePath {
  if (!qualified(native, value)) throw new TypeError('需要本机绝对路径');
  return value as string as NativePath;
}

export function posixPath(value: Input): PosixPath {
  if (
    !qualified(posix, value) ||
    value.includes('\\') ||
    posix.normalize(value) !== value ||
    (value !== '/' && value.endsWith('/'))
  )
    throw new TypeError('需要规范的 POSIX 绝对路径');
  return value as string as PosixPath;
}

function component(value: Input) {
  if (
    typeof value !== 'string' ||
    !value ||
    value === '.' ||
    value === '..' ||
    /[\\/:\0]/.test(value)
  ) {
    throw new TypeError('需要单个路径名称');
  }
  return value;
}

export const joinNative = (root: NativePath, ...parts: Input[]) =>
  nativePath(native.join(root, ...parts.map(component)));
export const joinPosix = (root: PosixPath, ...parts: Input[]) =>
  posixPath(posix.join(root, ...parts.map(component)));

export const sameNativePath = (a: NativePath, b: NativePath) =>
  native.resolve(a) === native.resolve(b);
export const nativeParent = (path: NativePath) => nativePath(native.dirname(path));
export const nativeName = (path: NativePath) => native.basename(path);
export const posixParent = (path: PosixPath) => posixPath(posix.dirname(path));
export const posixName = (path: PosixPath) => posix.basename(path);

// Lexical containment only. Resolve existing files and roots before checking an IO boundary.
export const isNativeSubPath = (root: NativePath, path: NativePath) =>
  strictChild(native, root, path);
export const isPosixSubPath = (root: PosixPath, path: PosixPath) => strictChild(posix, root, path);

export function nativeChildParts(root: NativePath, path: NativePath) {
  if (!isNativeSubPath(root, path)) throw new TypeError('路径不在目录内');
  return native.relative(root, path).split(native.sep);
}

export const pathDelimiter = native.delimiter;
export const isAbsoluteNative = (value: string) => qualified(native, value);
