import native from 'node:path';
import type { PlatformPath } from 'node:path';

// Internal lexical checks. Never infer the dialect from the input string.
function qualified(rules: PlatformPath, value: string) {
  if (typeof value !== 'string' || value.includes('\0') || !rules.isAbsolute(value)) return false;
  if (rules.sep === '/') return !value.split('/').includes('..');
  const parts = value.split(/[\\/]/);
  const drive = /^[a-z]:$/i.test(parts[0]);
  const unc =
    parts[0] === '' &&
    parts[1] === '' &&
    !!parts[2] &&
    !!parts[3] &&
    parts[2] !== '.' &&
    parts[2] !== '?' &&
    parts[3] !== '.';
  return (drive || unc) && !parts.includes('..');
}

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
export const pathDelimiter = native.delimiter;
export const isAbsoluteNative = (value: string) => qualified(native, value);
