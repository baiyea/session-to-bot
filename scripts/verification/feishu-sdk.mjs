import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { isBuiltin, registerHooks } from 'node:module';
import { Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { isSea } from 'node:sea';
import { pathToFileURL } from 'node:url';

// Installation checks never pass a path. Only the bundle unit test supplies a fixture.
const launcher = realpathSync(process.execPath);
assert(isSea() || process.argv[2], 'Expected the installed SEA runtime');
const app = process.platform === 'darwin' ? '../Resources/app' : 'app';
const dir = isSea()
  ? join(dirname(launcher), app, 'dist/channels/feishu')
  : realpathSync(process.argv[2]);
const modulePath = join(dir, 'sdk.js');
const licensePath = join(dir, 'LICENSES.txt');
for (const file of [modulePath, licensePath]) assert.equal(realpathSync(file), file);
const licenses = readFileSync(licensePath, 'utf8');
for (const name of ['@larksuiteoapi/node-sdk', 'ws', 'protobufjs']) {
  assert(licenses.includes(name + '@'), 'Missing license for ' + name);
}

const entry = pathToFileURL(modulePath).href;
registerHooks({
  resolve(id, context, next) {
    if (id !== entry && !isBuiltin(id)) throw new Error('External module: ' + id);
    return next(id, context);
  },
});
globalThis.fetch = Socket.prototype.connect = () => {
  process.exitCode = 1;
  throw new Error('Network access during offline Feishu SDK verification');
};
const sdk = await import(entry);
assert.deepEqual(Object.keys(sdk), ['EventDispatcher', 'WSClient', 'registerApp']);
assert.equal(typeof sdk.registerApp, 'function');
assert.equal(typeof new sdk.EventDispatcher({}).register, 'function');
assert.equal(typeof new sdk.WSClient({ appId: 'test', appSecret: 'test' }).start, 'function');
console.log('Runtime:', launcher, '\nFeishu SDK:', modulePath, '\nLicenses:', licensePath);
console.log('Offline Feishu SDK OK: EventDispatcher, WSClient, registerApp');
