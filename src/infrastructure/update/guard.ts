import { createHash } from 'node:crypto';
import { joinNative, nativeName, nativeParent, type NativePath } from '../../lib/path.js';
export function updateLocationKey(value: string) {
  return createHash('sha256')
    .update(process.platform === 'win32' ? value.toLowerCase() : value)
    .digest('hex')
    .slice(0, 20);
}
export function programGuard(root: NativePath) {
  return joinNative(nativeParent(root), '.session-to-bot-update-lock-' + updateLocationKey(root));
}
export function guardForExecutable(executable: NativePath) {
  if (!/^SessionToBot(?:\.exe)?$/i.test(nativeName(executable))) return;
  const root =
    process.platform === 'darwin'
      ? nativeParent(nativeParent(nativeParent(executable)))
      : nativeParent(executable);
  return programGuard(root);
}
