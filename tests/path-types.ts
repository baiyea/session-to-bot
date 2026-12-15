import {
  isNativeSubPath,
  joinNative,
  joinPosix,
  nativePath,
  posixPath,
  type NativePath,
  type PosixPath,
} from '../src/agents/codex/path.js';
// Compiled with noEmit, never executed. An unused @ts-expect-error fails CI.
declare const native: NativePath;
declare const posix: PosixPath;
joinNative(native, 'data');
joinPosix(posix, 'data');
// @ts-expect-error Wrong root
joinNative(posix, 'data');
// @ts-expect-error Unchecked root
joinPosix('/data', 'file');
// @ts-expect-error Absolute paths cannot be join components
joinNative(native, posix);
// @ts-expect-error Neither can native paths in POSIX joins
joinPosix(posix, native);
// @ts-expect-error Cross-dialect comparison
isNativeSubPath(native, posix);
// @ts-expect-error No implicit rebranding
nativePath(posix);
// @ts-expect-error No implicit rebranding
posixPath(native);
