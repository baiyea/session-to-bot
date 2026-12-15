// Run only with the packaged Windows SEA in an isolated, empty profile.
// Drive the real TrayJS helper through its JS callbacks without opening the user's browser.
import { registerHooks } from 'node:module';
import { isSea } from 'node:sea';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readdirSync } from 'node:fs';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
assert(isSea() && process.platform === 'win32');
const home = process.env.SESSION_TO_BOT_HOME;
assert(home && readdirSync(home).length === 0, 'Use an empty isolated directory');
const file = relative => pathToFileURL(join(dirname(process.execPath), 'app', relative)).href;
const main = file('dist/tray/main.js');
const capture = code => 'data:text/javascript,' + encodeURIComponent(code);
const urls = [];
globalThis.captureUrl = url => urls.push(new URL(url));
registerHooks({
  resolve(id, ctx, next) {
    if (ctx.parentURL === main && id === '@trayjs/trayjs') {
      const original = next(id, ctx).url;
      return {
        shortCircuit: true,
        url: capture(`import {Tray as Native} from '${original}'
 export class Tray extends Native {
 constructor(options){super(options);globalThis.nativeTray=this;globalThis.selectMenu=options.onClicked}
 }`),
      };
    }
    if (ctx.parentURL === main && id === './browser.js') {
      const original = next(id, ctx).url;
      return {
        shortCircuit: true,
        url: capture(`import {browserCommand} from '${original}'
 export const showStartError=()=>{}
 export async function openAdminBrowser(url){browserCommand(url);globalThis.captureUrl(url)}`),
      };
    }
    return next(id, ctx);
  },
});
const { requestControl } = await import(file('dist/core/backend/ipc/client.js'));
const status = () => requestControl({ command: 'status' });
const limit = AbortSignal.timeout(35000);
await import(main);
const tray = globalThis.nativeTray;
try {
  await once(tray, 'ready', { signal: limit });
  assert.equal((await status()).data.pid, null);
  for (let i = 1; i <= 2; i++) {
    globalThis.selectMenu('web');
    while (urls.length < i) await delay(50, undefined, { signal: limit });
    const { origin, hash } = urls.at(-1);
    const token = new URLSearchParams(hash.slice(1)).get('bootstrap');
    assert(token);
    const redeem = () =>
      fetch(origin + '/api/bootstrap', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
        signal: limit,
      });
    const logged = await redeem();
    assert.equal(logged.status, 200);
    assert.equal((await redeem()).status, 401);
    const response = await fetch(origin + '/api/control', {
      method: 'POST',
      headers: {
        origin,
        'content-type': 'application/json',
        cookie: logged.headers.get('set-cookie').split(';')[0],
        'x-session-to-bot-csrf': (await logged.json()).csrf,
      },
      body: JSON.stringify({ command: 'status' }),
      signal: limit,
    });
    const state = await response.json();
    assert.equal(state.data.running, false);
    assert.deepEqual(state, await status());
    console.log('native tray callback', i, 'pid', state.data.pid, 'version', state.data.version);
  }
  assert.equal(urls[0].origin, urls[1].origin);
  assert.notEqual(urls[0].hash, urls[1].hash);
} finally {
  const closed = once(tray, 'close', { signal: AbortSignal.timeout(10000) });
  globalThis.selectMenu('quit');
  await closed;
}
for (let i = 0; i < 50 && (await status()).data?.pid; i++) await delay(100);
assert.equal((await status()).data.pid, null);
console.log('Native helper, web reuse, independent one-use tokens and quit OK');
