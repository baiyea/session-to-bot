import { posix, win32 } from 'node:path';
import { expect, it } from 'vitest';
import {
  isNativeSubPath,
  isPosixSubPath,
  joinNative,
  joinPosix,
  nativePath,
  posixPath,
} from './path.js';
import { strictChild } from './path-rules.js';

it.each([
  [posix, '/a', '/a/b', true],
  [posix, '/a', '/a', false],
  [posix, '/a', '/ab/b', false],
  [posix, '/a', '/a/../b', false],
  [posix, '/a', '/a/../a/b', false],
  [posix, '/a', '/a/..logs/file', true],
  [win32, 'C:\\a', 'c:/a/b', true],
  [win32, 'C:\\a', 'C:\\ab\\b', false],
  [win32, 'C:\\a', 'C:\\a\\..\\b', false],
  [win32, 'C:\\a', 'D:\\a\\b', false],
  [win32, 'C:\\a', '\\a\\b', false],
  [win32, 'C:\\a', 'C:a\\b', false],
  [win32, '\\\\server\\share', '\\\\server\\share\\b', true],
  [win32, '\\\\server\\share', '\\\\server\\other\\b', false],
  [win32, '\\\\server\\share', '\\\\other\\share\\b', false],
] as const)('checks strict containment %#', (rules, root, path, expected) => {
  expect(strictChild(rules, root, path)).toBe(expected);
});

it('keeps POSIX joins independent of the host and native joins usable locally', () => {
  const root = posixPath('/codex');
  const child = joinPosix(root, 'tmp', 'arg0-macos');
  expect(child).toBe('/codex/tmp/arg0-macos');
  expect(isPosixSubPath(root, child)).toBe(true);
  const dir = nativePath(process.cwd());
  expect(isNativeSubPath(dir, joinNative(dir, 'logs'))).toBe(true);
});

it.each(['', '.', '..', '../log', 'a/b', 'a\\b', 'C:logs', '\0'])(
  'rejects unsafe join component %j',
  part => {
    expect(() => joinPosix(posixPath('/codex'), part)).toThrow();
    expect(() => joinNative(nativePath(process.cwd()), part)).toThrow();
  },
);

it('rejects ambiguous roots and noncanonical POSIX policy paths', () => {
  for (const path of ['relative', '/a/../b', '/a//b', '/a/./b', '/a\\b', '/a\0b']) {
    expect(() => posixPath(path)).toThrow();
  }
  expect(() => nativePath('relative')).toThrow();
});
