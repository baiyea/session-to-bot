import native from 'node:path';
import { qualified, strictChild } from './path-rules.ts';

declare const dialect: unique symbol;
export type NativePath = string & { readonly [dialect]: 'native' };
// Plain input only. A branded path cannot be rebranded or used as a join component.
type Input = string & { readonly [dialect]?: never };

export function nativePath(value: Input): NativePath {
  if (!qualified(native, value)) throw new TypeError('需要本机绝对路径');
  return value as string as NativePath;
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
export const nativeParent = (path: NativePath) => nativePath(native.dirname(path));
export const nativeName = (path: NativePath) => native.basename(path);
// Lexical containment only. Resolve existing files and roots before checking an IO boundary.
export const isNativeSubPath = (root: NativePath, path: NativePath) =>
  strictChild(native, root, path);
export const isAbsoluteNative = (value: string) => qualified(native, value);
