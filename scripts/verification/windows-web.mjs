import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Use the installed launcher and IPC client, never the checkout's build.
const client = join(dirname(process.execPath), 'app/dist/infrastructure/ipc/control-client.js');
const { requestControl } = await import(pathToFileURL(client).href);
const [, , pid, version] = process.argv;
const web = await requestControl({ command: 'openWeb' });
assert(web.ok, 'Cannot start the installed management server');
const { origin, hostname, hash } = new URL(web.data.url);
assert.equal(hostname, '127.0.0.1');
const headers = { origin, 'content-type': 'application/json' };
const post = (route, body) =>
  fetch(origin + '/api/' + route, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
const token = new URLSearchParams(hash.slice(1)).get('bootstrap');
const auth = await post('bootstrap', { token });
assert.equal(auth.status, 200);
headers.cookie = auth.headers.get('set-cookie').split(';')[0];
headers['x-session-to-bot-csrf'] = (await auth.json()).csrf;
const response = await post('control', { command: 'status' });
assert.equal(response.status, 200);
const result = await response.json();
assert(result.ok, `Installed management page cannot reach the bridge: ${result.code}`);
assert.equal(result.data.pid, Number(pid));
assert.equal(result.data.version, version);
assert.equal(result.data.state, 'running');
console.log('Installed Windows management IPC OK');
