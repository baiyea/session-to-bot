// Exercise the packaged tray without opening the user's default browser or logging URLs.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const execFile = childProcess.execFile;
let previous;
childProcess.execFile = (command, args, ...options) => {
  if (command !== '/usr/bin/open') return execFile(command, args, ...options);
  const url = new URL(args[0]);
  assert(url.hostname === '127.0.0.1' && url.hash.startsWith('#bootstrap='));
  assert(!previous || (url.origin === previous.origin && url.hash !== previous.hash));
  previous = url;
  appendFileSync(join(process.env.SESSION_TO_BOT_HOME, 'browser-opens'), '+');
  return execFile('/usr/bin/true', [], ...options);
};
syncBuiltinESMExports();
const app = join(dirname(process.execPath), '../Resources/app');
await import(pathToFileURL(join(app, 'dist/tray/main.js')).href);
