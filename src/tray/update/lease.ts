import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { updateLocationKey as key } from './guard.js';
import type { NativePath } from './path.js';

export class InstallBusyError extends Error {}

// A process-bound lock is released by the OS when the tray or helper dies.
export async function withLease<T>(state: NativePath, work: () => Promise<T>, wait = false) {
  const server = createServer(socket => socket.destroy());
  const port = 49_152 + (parseInt(key(state).slice(0, 4), 16) % 16_384);
  for (let retry = 0; ; retry++) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      break;
    } catch (error) {
      server.removeAllListeners('error');
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || !wait || retry >= 30)
        throw new InstallBusyError('已有更新正在处理中');
      await delay(100);
    }
  }
  try {
    return await work();
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
