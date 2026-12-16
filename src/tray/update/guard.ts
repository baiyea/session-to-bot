import { createHash } from 'node:crypto';
import { nativePath, type NativePath } from './path.js';
import { installationGuard } from '../../core/backend/ipc/client.js';
export function updateLocationKey(value: string) {
  return createHash('sha256')
    .update(process.platform === 'win32' ? value.toLowerCase() : value)
    .digest('hex')
    .slice(0, 20);
}
export function programGuard(root: NativePath) {
  return nativePath(installationGuard(root));
}
