import { createRequire } from 'node:module';

export function listenForReopen(open: () => void) {
  const poll: () => boolean = createRequire(import.meta.url)('./mac-reopen.node');
  // AppKit and libuv share the main thread. Never block Node waiting for a Finder event.
  const timer = setInterval(() => {
    if (poll()) open();
  }, 250);
  timer.unref();
  return () => clearInterval(timer);
}
