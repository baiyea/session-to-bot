// Run through the packaged SEA with an expendable installation, data directory and signed fixture.
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isSea } from 'node:sea';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

assert(
  isSea() && process.env.SESSION_TO_BOT_HOME,
  'Use a packaged test launcher and an isolated profile',
);
const [fixture, release, mode] = process.argv.slice(2);
assert(mode === undefined || mode === 'cached-package');
const root = await realpath(fixture);
for (const entry of [process.execPath, process.env.SESSION_TO_BOT_HOME, release]) {
  const child = relative(root, await realpath(entry));
  assert(
    child && child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child),
    'The installation, profile and release must all belong to the test fixture',
  );
}
const app =
  process.platform === 'darwin'
    ? join(dirname(process.execPath), '..', 'Resources', 'app')
    : join(dirname(process.execPath), 'app');
const load = file => import(pathToFileURL(join(app, 'dist', file)).href);
const { detectInstallation } = await load('infrastructure/update/install.js');
const { createUpdateMenu } = await load('tray/update.js');
const { trayMenu } = await load('tray/menu.js');
const { RELEASE_REPO, RELEASE_INDEX_NAME, releaseAssetName } = await load('lib/release-index.js');
const installation = await detectInstallation();
assert(installation, 'Installed package identity could not be verified');
const { version: currentVersion } = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
const base = `https://github.com/${RELEASE_REPO}/releases/`;
const latest = base + 'latest/download/' + RELEASE_INDEX_NAME;
const requests = [];
let handedOff = false;
const menu = () =>
  createUpdateMenu(
    () => {},
    () => {
      handedOff = true;
    },
  );
globalThis.fetch = async url => {
  requests.push(url);
  throw new Error('Offline test transport');
};
const offline = menu();
await offline.start();
assert.deepEqual(requests, [latest, 'https://gh-proxy.com/' + latest]);
assert.equal(offline.state().latest, undefined);
await offline.click();
assert(!handedOff);
offline.close();

requests.length = 0;
// Only the transport is substituted. The tray verifies the signature and the package bytes.
globalThis.fetch = async url => {
  requests.push(url);
  assert.equal(url, latest);
  return new Response(await readFile(join(release, RELEASE_INDEX_NAME)));
};
const tray = menu();
await tray.start();
assert.deepEqual(requests, [latest]);
const { latest: version } = tray.state();
assert(version);
const actions = trayMenu('running', tray.state()).filter(
  item => item.id.startsWith('update-') && item.enabled,
);
assert.deepEqual(
  actions.map(item => item.title),
  ['立即更新'],
);
const name = releaseAssetName(version, installation.kind);
const packageURL = `${base}download/v${version}/${name}`;
if (!mode) {
  const { requestControl } = await load('infrastructure/ipc/control-client.js');
  const before = await requestControl({ command: 'status' });
  assert(before.ok && before.data.state === 'running');
  globalThis.fetch = async url => {
    requests.push(url);
    throw new Error('Download connection lost');
  };
  await tray.click();
  assert.deepEqual(requests, [latest, packageURL]);
  assert(!handedOff);
  const after = await requestControl({ command: 'status' });
  assert(after.ok && after.data.state === 'running' && after.data.pid === before.data.pid);
  requests.pop();
}
globalThis.fetch = async (url, options) => {
  requests.push(url);
  assert.equal(url, packageURL);
  assert.equal(new Headers(options?.headers).has('range'), false);
  assert(!mode, 'A verified cached package must not be downloaded again');
  return new Response(Readable.toWeb(createReadStream(join(release, name))));
};
await tray.click();
assert(handedOff, tray.state().notice);
assert.deepEqual(requests, mode ? [latest] : [latest, packageURL]);
tray.close();
console.log('Installation handed off:', currentVersion, '->', version, installation.kind);
