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
assert(mode === undefined || mode === 'offline-retry');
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
const { detectInstallation } = await load('tray/update/install.js');
const { createUpdateMenu } = await load('tray/update/menu.js');
const { checkUpdate, preparePackage, restoreReadyPackage } = await load('tray/update/download.js');
const { RELEASE_REPO, RELEASE_INDEX_NAME } = await load('tray/update/release-index.js');
const installation = await detectInstallation();
assert(installation, 'Installed package identity could not be verified');
const { version: currentVersion } = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
const cache = join(process.env.SESSION_TO_BOT_HOME, 'updates', 'packages');
const base = `https://github.com/${RELEASE_REPO}/releases/`;
const latest = base + 'latest/download/' + RELEASE_INDEX_NAME;
const requests = [];
let handoffs = 0;
const menu = createUpdateMenu(
  () => {},
  () => {
    handoffs++;
  },
);
const item = id => menu.items().find(entry => entry.id === id);
const verifyMenu = id =>
  assert(item(id)?.enabled, item('update-status')?.title ?? 'Missing menu action: ' + id);
async function offline(url) {
  requests.push(url);
  throw new Error('Offline test transport');
}
if (mode !== 'offline-retry') {
  // Only the transport is substituted. The installed downloader verifies the real package bytes.
  globalThis.fetch = async url => {
    assert.equal(url, latest);
    return new Response(await readFile(join(release, RELEASE_INDEX_NAME)));
  };
  verifyMenu('update-check');
  await menu.click('update-check');
  verifyMenu('update-download');
  const { verifyReleaseIndex, bundledReleaseKeys } = await load('tray/update/release-index.js');
  const index = verifyReleaseIndex(
    await readFile(join(release, RELEASE_INDEX_NAME)),
    bundledReleaseKeys(),
  );
  const { version } = index;
  const asset = index.assets.find(entry => entry.kind === installation.kind);
  globalThis.fetch = async (url, options) => {
    assert.equal(url, `${base}download/v${version}/${asset.name}`);
    assert.equal(new Headers(options?.headers).has('range'), false);
    requests.push(url);
    return new Response(Readable.toWeb(createReadStream(join(release, asset.name))));
  };
  await menu.click('update-download');
  verifyMenu('update-later');
  await menu.click('update-later');
  assert.equal(handoffs, 0);
  assert.equal(requests.length, 1);
}
requests.length = 0;
globalThis.fetch = offline;
await assert.rejects(checkUpdate(currentVersion, installation.kind), /GitHub 和 gh-proxy.com/);
assert.deepEqual(requests, [latest, 'https://gh-proxy.com/' + latest]);
const ready = await restoreReadyPackage(currentVersion, installation.kind, cache);
assert(ready, 'The signed package must be available offline');
const { version, asset } = ready.update;
assert.equal(await preparePackage(version, asset, cache), ready.path);
assert.equal(requests.length, 2, 'Offline installation must reuse the cached package');
if (mode === 'offline-retry') await menu.restore();
verifyMenu('update-install');
await menu.click('update-install');
assert.equal(handoffs, 1, item('update-status')?.title);
assert.equal(requests.length, 2);
menu.close();
console.log('Installation handed off:', currentVersion, '->', version, asset.kind);
