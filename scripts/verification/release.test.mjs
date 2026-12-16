import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { verifyReleaseIndex } from '../../src/tray/update/release-index.ts';
import {
  assembleRelease,
  baselineAsset,
  draft,
  recordCandidate,
  source,
  verifyBaseline,
} from './release.mjs';

const sha = 'a'.repeat(40);
const version = '1.2.3';
const tag = 'v' + version;
const repo = 'baiyea/session-to-bot';
const env = {
  GITHUB_EVENT_NAME: 'push',
  GITHUB_REF_NAME: tag,
  GITHUB_SHA: sha,
  GITHUB_REPOSITORY: repo,
  GITHUB_REF: 'refs/tags/' + tag,
  GITHUB_REF_PROTECTED: 'true',
};
const event = { created: true };

it('requires a new stable tag with the exact package version', () => {
  const cli = vi.fn();
  for (const name of ['workflow_dispatch', 'pull_request']) {
    expect(() => source({ ...env, GITHUB_EVENT_NAME: name }, event, version, cli)).toThrow();
  }
  expect(() => source(env, {}, version, cli)).toThrow();
  expect(() => source({ ...env, GITHUB_REF_PROTECTED: 'false' }, event, version, cli)).toThrow();
  expect(() =>
    source({ ...env, GITHUB_REPOSITORY: 'fork/project' }, event, version, cli),
  ).toThrow();
  expect(() => source(env, event, '1.2.4', cli)).toThrow();
  for (const v of ['01.2.3', '1.2.3-rc.1']) {
    expect(() =>
      source({ ...env, GITHUB_REF_NAME: 'v' + v, GITHUB_REF: 'refs/tags/v' + v }, event, v, cli),
    ).toThrow();
  }
  expect(cli).not.toHaveBeenCalled();
});

it('requires tag protection, unchanged SHA, main ancestry and both successful main jobs', () => {
  const jobs = ['windows-latest', 'macos-15'].map(os => ({
    name: `check (${os})`,
    conclusion: 'success',
  }));
  const run = {
    id: 1,
    head_sha: sha,
    status: 'completed',
    conclusion: 'success',
    html_url: 'checks',
  };
  function check(overrides = {}) {
    const answers = {
      'rulesets?per_page=100': [{ target: 'tag', enforcement: 'active', id: 1 }],
      'rulesets/1': {
        conditions: { ref_name: { include: ['refs/tags/v*'], exclude: [] } },
        rules: [{ type: 'update' }, { type: 'deletion' }],
      },
      'commits/refs%2Ftags%2Fv1.2.3': sha,
      [`compare/${sha}...main?per_page=1`]: sha,
      [`actions/workflows/check.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=1`]: run,
      'actions/runs/1/jobs': jobs,
      ...overrides,
    };
    return source(env, event, version, (_, path) => {
      const result = answers[path.replace('repos/baiyea/session-to-bot/', '')];
      return typeof result === 'string' ? result : JSON.stringify(result);
    });
  }
  expect(check()).toEqual({ tag, sha, repo, checks: 'checks' });
  for (const bad of [
    { 'rulesets?per_page=100': [] },
    { 'commits/refs%2Ftags%2Fv1.2.3': 'changed' },
    { [`compare/${sha}...main?per_page=1`]: 'other' },
    { 'actions/runs/1/jobs': jobs.slice(1) },
    { 'actions/runs/1/jobs': [jobs[0], { ...jobs[1], conclusion: 'skipped' }] },
  ])
    expect(() => check(bad)).toThrow();
  run.conclusion = 'failure';
  expect(() => check()).toThrow();
});

const names = [
  'session-to-bot-1.2.3-darwin-arm64.dmg',
  'session-to-bot-1.2.3-win32-x64-Setup.exe',
  'session-to-bot-1.2.3-win32-x64.zip',
];
const origin = { repo, ref: 'refs/tags/' + tag, sha, runId: '10', runAttempt: '2' };
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const signing = { keyId: 'local-test', privateKey };
const publicKeys = JSON.stringify({
  'local-test': publicKey.export({ type: 'spki', format: 'pem' }),
});
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function packageFixture(dir, name, bytes) {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  writeFileSync(path + '.sha256', hash(bytes) + '  ' + name + '\n');
  return path;
}

async function releaseFixture(test) {
  const dir = mkdtempSync(join(tmpdir(), 'stb-release-'));
  const platforms = { macos: join(dir, 'mac'), windows: join(dir, 'win') };
  try {
    for (const folder of Object.values(platforms)) mkdirSync(folder);
    packageFixture(platforms.macos, names[0], 'mac');
    packageFixture(platforms.windows, names[1], 'setup');
    packageFixture(platforms.windows, names[2], 'zip');
    await test({ dir, platforms, destination: join(dir, 'release') });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function record(platforms, winOrigin = origin, macOrigin = origin) {
  for (const [platform, folder] of Object.entries(platforms)) {
    await recordCandidate(
      folder,
      platform,
      version,
      platform === 'windows' ? winOrigin : macOrigin,
      publicKeys,
    );
  }
  for (const name of names) {
    rmSync(join(name.endsWith('.dmg') ? platforms.macos : platforms.windows, name + '.sha256'));
  }
}

it('signs four public attachments after retrying only the failed Windows job', async () => {
  await releaseFixture(async ({ platforms, destination }) => {
    await record(platforms, origin, { ...origin, runAttempt: '1' });
    const files = await assembleRelease(
      platforms,
      destination,
      version,
      origin,
      publicKeys,
      signing,
    );
    const bytes = readFileSync(join(destination, 'update-v1.json'));
    expect(files).toEqual([
      { name: names[0], size: 3, digest: 'sha256:' + hash('mac') },
      { name: names[1], size: 5, digest: 'sha256:' + hash('setup') },
      { name: names[2], size: 3, digest: 'sha256:' + hash('zip') },
      { name: 'update-v1.json', size: bytes.length, digest: 'sha256:' + hash(bytes) },
    ]);
    expect(verifyReleaseIndex(bytes, new Map([['local-test', publicKey]]))).toEqual({
      schema: 1,
      dataFormat: 'stb-jsonl-v1',
      repo,
      version,
      assets: [
        { kind: 'dmg', name: names[0], size: 3, sha256: hash('mac') },
        { kind: 'setup', name: names[1], size: 5, sha256: hash('setup') },
        { kind: 'zip', name: names[2], size: 3, sha256: hash('zip') },
      ],
    });
    const envelope = JSON.parse(bytes);
    const payload = Buffer.from(envelope.payload, 'base64');
    payload[0] ^= 1;
    envelope.payload = payload.toString('base64');
    expect(() =>
      verifyReleaseIndex(
        Buffer.from(JSON.stringify(envelope)),
        new Map([['local-test', publicKey]]),
      ),
    ).toThrow('signature');
    await expect(
      assembleRelease(platforms, join(destination, 'second'), version, origin, publicKeys, {
        ...signing,
        privateKey: generateKeyPairSync('ed25519').privateKey,
      }),
    ).rejects.toThrow('signature');
  });
});

it('requires the correct platform and complete unchanged packages from the same run attempt', async () => {
  for (const mismatch of [
    { sha: 'b'.repeat(40) },
    { ref: 'refs/tags/v1.2.4' },
    { runId: '11' },
    { runAttempt: '3' },
    { runAttempt: '01' },
  ]) {
    await releaseFixture(async ({ platforms, destination }) => {
      await record(platforms, { ...origin, ...mismatch });
      await expect(
        assembleRelease(platforms, destination, version, origin, publicKeys, signing),
      ).rejects.toThrow('receipt');
    });
  }
  await releaseFixture(async ({ platforms, destination }) => {
    await expect(
      recordCandidate(platforms.macos, 'windows', version, origin, publicKeys),
    ).rejects.toThrow();
    await record(platforms);
    await expect(
      assembleRelease(
        { ...platforms, windows: platforms.macos },
        destination,
        version,
        origin,
        publicKeys,
        signing,
      ),
    ).rejects.toThrow();
    const changedKeys = JSON.stringify({
      ...JSON.parse(publicKeys),
      second: publicKey.export({ type: 'spki', format: 'pem' }),
    });
    await expect(
      assembleRelease(platforms, destination, version, origin, changedKeys, signing),
    ).rejects.toThrow('receipt');
    writeFileSync(join(platforms.windows, names[2]), 'lost bytes');
    await expect(
      assembleRelease(platforms, destination, version, origin, publicKeys, signing),
    ).rejects.toThrow('receipt');
    rmSync(platforms.windows, { recursive: true });
    await expect(
      assembleRelease(platforms, destination, version, origin, publicKeys, signing),
    ).rejects.toThrow();
  });
});

it('verifies v0.1.3 via its sidecar and requires a valid signed index for newer baselines', async () => {
  await releaseFixture(async ({ dir, platforms, destination }) => {
    const legacyName = 'session-to-bot-0.1.3-win32-x64-Setup.exe';
    const legacy = packageFixture(dir, legacyName, 'legacy');
    expect(baselineAsset('v0.1.3')).toBe(legacyName + '.sha256');
    expect(baselineAsset('v0.2.0')).toBe('update-v1.json');
    await expect(verifyBaseline(legacy, '')).resolves.toBeUndefined();
    writeFileSync(legacy, 'corrupt');
    await expect(verifyBaseline(legacy, '')).rejects.toThrow('checksum');
    await record(platforms);
    await assembleRelease(platforms, destination, version, origin, publicKeys, signing);
    const setup = join(destination, names[1]);
    await expect(verifyBaseline(setup, publicKeys)).resolves.toBeUndefined();
    const signedPath = join(destination, 'update-v1.json');
    const signed = JSON.parse(readFileSync(signedPath));
    signed.signature = Buffer.alloc(64).toString('base64');
    writeFileSync(signedPath, JSON.stringify(signed));
    await expect(verifyBaseline(setup, publicKeys)).rejects.toThrow('signature');
    rmSync(signedPath);
    packageFixture(destination, names[1], 'setup');
    await expect(verifyBaseline(setup, publicKeys)).rejects.toThrow('update-v1.json');
  });
});

it('only creates a new draft and checks every uploaded asset digest', async () => {
  const ref = { tag, sha, repo, checks: 'checks' };
  const files = [...names, 'update-v1.json'].map(name => ({
    name,
    size: 20,
    digest: 'sha256:abc',
  }));
  const result = {
    tag_name: tag,
    draft: true,
    html_url: 'draft',
    assets: files.map(file => ({ ...file, state: 'uploaded' })),
  };
  const existing = vi.fn(() => '12');
  const prepare = vi.fn(async () => files);
  await expect(draft(ref, prepare, 'run', existing)).rejects.toThrow('already exists');
  expect(prepare).not.toHaveBeenCalled();
  expect(existing).toHaveBeenCalledTimes(1);
  async function create() {
    const cli = vi
      .fn()
      .mockReturnValueOnce('')
      .mockReturnValueOnce('draft')
      .mockReturnValueOnce('12')
      .mockReturnValueOnce(JSON.stringify(result));
    const url = await draft(ref, prepare, 'run', cli);
    expect(cli.mock.calls[1]).toEqual(
      expect.arrayContaining(['create', tag, '--draft', '--verify-tag', sha]),
    );
    return url;
  }
  await expect(create()).resolves.toBe('draft');
  result.assets[0].digest = null;
  await expect(create()).rejects.toThrow('Invalid remote asset');
});
