import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, sign } from 'node:crypto';
import {
  appendFileSync,
  constants,
  copyFileSync,
  createReadStream,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bundledReleaseKeys,
  compareReleaseVersions,
  readReleaseKeys,
  releaseAssetName,
  RELEASE_INDEX_MAX_BYTES,
  RELEASE_INDEX_NAME,
  RELEASE_KINDS,
  RELEASE_REPO,
  verifyReleaseIndex,
} from '../../src/tray/update/release-index.ts';

const FIRST_SIGNED_RELEASE = '0.2.0';
const RECEIPT = 'candidate.json';
const platformKinds = { macos: ['dmg'], windows: ['setup', 'zip'] };

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim();

export function source(env, event, version, cli = gh) {
  const { GITHUB_REF_NAME: tag, GITHUB_SHA: sha, GITHUB_REPOSITORY: repo } = env;
  assert(env.GITHUB_EVENT_NAME === 'push' && event.created === true && !event.deleted);
  assert.equal(repo, RELEASE_REPO, 'Unexpected release repository');
  assert.equal(env.GITHUB_REF_PROTECTED, 'true', 'Release tag is not protected');
  assert.equal(env.GITHUB_REF, `refs/tags/${tag}`);
  assert.match(tag, /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.equal(tag, `v${version}`, 'Tag must match package.json');
  assert(
    compareReleaseVersions(version, FIRST_SIGNED_RELEASE) >= 0,
    'Cannot sign an old-format release',
  );
  assert.match(sha, /^[0-9a-f]{40}$/);
  const api = (path, query) => cli('api', `repos/${repo}/${path}`, '--jq', query);
  const rulesets = JSON.parse(api('rulesets?per_page=100', '.'));
  assert(
    rulesets.some(set => {
      if (set.target !== 'tag' || set.enforcement !== 'active') return false;
      const { conditions, rules } = JSON.parse(api(`rulesets/${set.id}`, '.'));
      const { include, exclude } = conditions.ref_name;
      return (
        include.includes('refs/tags/v*') &&
        exclude.length === 0 &&
        ['update', 'deletion'].every(type => rules.some(rule => rule.type === type))
      );
    }),
    'Protect v* tags against updates and deletion before releasing',
  );
  // Resolve both lightweight and annotated tags to a commit, including on reruns.
  assert.equal(api('commits/' + encodeURIComponent(env.GITHUB_REF), '.sha'), sha);
  assert.equal(api(`compare/${sha}...main?per_page=1`, '.merge_base_commit.sha'), sha);
  const run = JSON.parse(
    api(
      `actions/workflows/check.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=1`,
      '.workflow_runs[0]',
    ),
  );
  assert(
    run?.head_sha === sha && run.status === 'completed' && run.conclusion === 'success',
    'Wait for the main push checks on this SHA',
  );
  const jobs = JSON.parse(api(`actions/runs/${run.id}/jobs`, '.jobs'));
  for (const platform of ['windows-latest', 'macos-15']) {
    assert(
      jobs.some(j => j.name === `check (${platform})` && j.conclusion === 'success'),
      `Missing successful main check on ${platform}`,
    );
  }
  return { tag, sha, repo, checks: run.html_url };
}

function exactNames(directory, names) {
  assert.deepEqual(readdirSync(directory).sort(), names.toSorted(), 'Unexpected release file set');
}

function smallFile(path) {
  const stat = lstatSync(path);
  assert(
    stat.isFile() && stat.size > 0 && stat.size <= RELEASE_INDEX_MAX_BYTES,
    `Invalid size for ${path}`,
  );
  return readFileSync(path);
}

async function fileDigest(directory, name) {
  const path = join(directory, name);
  const stat = lstatSync(path);
  assert(stat.isFile() && Number.isSafeInteger(stat.size) && stat.size > 0, `Invalid file ${name}`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { name, size: stat.size, sha256: hash.digest('hex') };
}

async function packageDigest(directory, version, kind) {
  return { kind, ...(await fileDigest(directory, releaseAssetName(version, kind))) };
}

function verifyChecksum(directory, { name, sha256 }) {
  assert.equal(
    smallFile(join(directory, name + '.sha256')).toString(),
    `${sha256}  ${name}\n`,
    `Invalid checksum for ${name}`,
  );
}

function keyDigest(keys) {
  const entries = [...keys.keys()]
    .sort()
    .map(id => [id, keys.get(id).export({ type: 'spki', format: 'der' }).toString('base64')]);
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

function receipt(platform, version, origin, keys, assets) {
  return { platform, version, ...origin, keyDigest: keyDigest(keys), assets };
}

export async function recordCandidate(directory, platform, version, origin, publicKeys) {
  assert(Object.hasOwn(platformKinds, platform), 'Invalid candidate platform');
  const kinds = platformKinds[platform];
  const names = kinds.map(kind => releaseAssetName(version, kind));
  exactNames(
    directory,
    names.flatMap(name => [name, name + '.sha256']),
  );
  const assets = await Promise.all(kinds.map(kind => packageDigest(directory, version, kind)));
  for (const asset of assets) verifyChecksum(directory, asset);
  const data = receipt(platform, version, origin, readReleaseKeys(publicKeys), assets);
  writeFileSync(join(directory, RECEIPT), JSON.stringify(data) + '\n', { flag: 'wx' });
  return data;
}

export function signReleaseIndex(version, assets, { keyId, privateKey }, keys) {
  const payload = Buffer.from(
    JSON.stringify({ schema: 1, dataFormat: 'stb-jsonl-v1', repo: RELEASE_REPO, version, assets }),
  );
  const envelope = {
    keyId,
    payload: payload.toString('base64'),
    signature: sign(null, payload, privateKey).toString('base64'),
  };
  const bytes = Buffer.from(JSON.stringify(envelope) + '\n');
  verifyReleaseIndex(bytes, keys);
  return bytes;
}

export async function assembleRelease(
  platforms,
  destination,
  version,
  origin,
  publicKeys,
  signing,
) {
  const keys = readReleaseKeys(publicKeys);
  assert(keys.size > 0, 'Configure the public release keys');
  const verified = new Map();
  for (const [platform, kinds] of Object.entries(platformKinds)) {
    const directory = platforms[platform];
    exactNames(directory, [RECEIPT, ...kinds.map(kind => releaseAssetName(version, kind))]);
    const assets = await Promise.all(kinds.map(kind => packageDigest(directory, version, kind)));
    const recorded = JSON.parse(smallFile(join(directory, RECEIPT)));
    const { runAttempt } = recorded ?? {};
    // A successful platform job can be reused when only the failed jobs were rerun.
    assert(
      typeof runAttempt === 'string' &&
        /^[1-9]\d*$/.test(runAttempt) &&
        Number.isSafeInteger(Number(runAttempt)) &&
        Number(runAttempt) <= Number(origin.runAttempt),
      `Invalid ${platform} candidate receipt attempt`,
    );
    assert.deepEqual(
      recorded,
      receipt(platform, version, { ...origin, runAttempt }, keys, assets),
      `Invalid ${platform} candidate receipt`,
    );
    for (const asset of assets) verified.set(asset.kind, { directory, asset });
  }
  mkdirSync(destination);
  const assets = [];
  for (const kind of RELEASE_KINDS) {
    const { directory, asset } = verified.get(kind);
    copyFileSync(
      join(directory, asset.name),
      join(destination, asset.name),
      constants.COPYFILE_EXCL,
    );
    const staged = await packageDigest(destination, version, kind);
    assert.deepEqual(staged, asset, `Release copy changed ${asset.name}`);
    assets.push(staged);
  }
  const index = signReleaseIndex(version, assets, signing, keys);
  writeFileSync(join(destination, RELEASE_INDEX_NAME), index, { flag: 'wx' });
  return [...assets, await fileDigest(destination, RELEASE_INDEX_NAME)].map(
    ({ name, size, sha256 }) => ({ name, size, digest: 'sha256:' + sha256 }),
  );
}

export function baselineAsset(tag) {
  assert(tag?.startsWith('v'), 'Invalid stable baseline tag');
  const version = tag.slice(1);
  return compareReleaseVersions(version, FIRST_SIGNED_RELEASE) < 0
    ? releaseAssetName(version, 'setup') + '.sha256'
    : RELEASE_INDEX_NAME;
}

export async function verifyBaseline(setup, publicKeys) {
  const name = basename(setup);
  const version = /^session-to-bot-(.+)-win32-x64-Setup\.exe$/.exec(name)?.[1];
  assert(version && name === releaseAssetName(version, 'setup'), 'Invalid baseline Setup filename');
  const directory = dirname(setup);
  const signed = baselineAsset('v' + version) === RELEASE_INDEX_NAME;
  if (!signed) {
    verifyChecksum(directory, await fileDigest(directory, name));
    return;
  }
  const index = verifyReleaseIndex(
    smallFile(join(directory, RELEASE_INDEX_NAME)),
    readReleaseKeys(publicKeys),
  );
  assert.equal(index.version, version, 'Baseline index version mismatch');
  assert.deepEqual(
    index.assets.find(asset => asset.kind === 'setup'),
    await packageDigest(directory, version, 'setup'),
    'Baseline Setup digest mismatch',
  );
}

export async function draft({ tag, sha, repo, checks }, prepare, runUrl, cli = gh) {
  // List with the write token so existing drafts are visible too. API errors must stop creation.
  const releases = `repos/${repo}/releases`;
  const find = () =>
    cli('api', '--paginate', releases, '--jq', `.[] | select(.tag_name == "${tag}") | .id`);
  assert.equal(find(), '', 'Release already exists. Inspect it manually.');
  const files = await prepare();
  assert.deepEqual(
    files.map(file => file.name).sort(),
    [RELEASE_INDEX_NAME, ...RELEASE_KINDS.map(kind => releaseAssetName(tag.slice(1), kind))].sort(),
    'Unexpected draft asset set',
  );
  cli(
    'release',
    'create',
    tag,
    '--repo',
    repo,
    '--draft',
    '--verify-tag',
    '--target',
    sha,
    '--title',
    `SessionToBot ${tag}`,
    '--generate-notes',
    '--notes',
    `Commit \`${sha}\` · [Main checks](${checks}) · [Package verification](${runUrl})`,
    ...files.map(f => join('release', f.name)),
  );
  const id = find();
  assert.match(id, /^\d+$/, 'Expected one draft for this tag');
  const result = JSON.parse(cli('api', `${releases}/${id}`));
  assert(result.draft && result.tag_name === tag && result.assets.length === files.length);
  for (const { name, size, digest } of files) {
    assert(
      result.assets.some(
        a => a.state === 'uploaded' && a.name === name && a.size === size && a.digest === digest,
      ),
      `Invalid remote asset ${name}`,
    );
  }
  return result.html_url;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { version } = JSON.parse(readFileSync('package.json'));
  const env = process.env;
  const publicKeys = env.STB_RELEASE_PUBLIC_KEYS || '{}';
  const origin = {
    repo: env.GITHUB_REPOSITORY,
    ref: env.GITHUB_REF,
    sha: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID,
    runAttempt: env.GITHUB_RUN_ATTEMPT,
  };
  const [mode, argument] = process.argv.slice(2);
  if (mode === 'baseline-file') {
    console.log(baselineAsset(argument));
  } else if (mode === 'baseline') {
    await verifyBaseline(argument, publicKeys);
    console.log('Verified previous Windows Setup');
  } else if (mode === 'keys') {
    assert.equal(
      keyDigest(bundledReleaseKeys()),
      keyDigest(readReleaseKeys(publicKeys)),
      'Embedded release keys mismatch',
    );
    console.log('Embedded release keys verified');
  } else if (mode === 'candidate') {
    const platform = { 'darwin-arm64': 'macos', 'win32-x64': 'windows' }[
      process.platform + '-' + process.arch
    ];
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    assert.equal(sha, origin.sha, 'Unexpected candidate checkout');
    console.log(await recordCandidate('release', platform, version, origin, publicKeys));
  } else {
    assert(['source', 'draft'].includes(mode), 'Unknown release command');
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH));
    const ref = source(env, event, version);
    console.log(ref);
    if (mode === 'draft') {
      const runUrl = `${env.GITHUB_SERVER_URL}/${ref.repo}/actions/runs/${env.GITHUB_RUN_ID}`;
      const prepare = () =>
        assembleRelease(
          { macos: 'candidate-mac', windows: 'candidate-win' },
          'release',
          version,
          origin,
          publicKeys,
          { keyId: env.STB_RELEASE_KEY_ID, privateKey: env.STB_RELEASE_PRIVATE_KEY },
        );
      const url = await draft(ref, prepare, runUrl);
      appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `[Verified draft ${ref.tag}](${url}) for ${ref.sha}\n`,
      );
    }
  }
}
