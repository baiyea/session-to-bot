import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { assets, draft, source } from './release.mjs';

const sha = 'a'.repeat(40);
const version = '1.2.3';
const tag = 'v' + version;
const repo = 'owner/project';
const env = {
  GITHUB_EVENT_NAME: 'push',
  GITHUB_REF_NAME: tag,
  GITHUB_SHA: sha,
  GITHUB_REPOSITORY: repo,
  GITHUB_REF: 'refs/tags/' + tag,
};
const event = { created: true };

it('requires a new stable tag with the exact package version', () => {
  const cli = vi.fn();
  for (const name of ['workflow_dispatch', 'pull_request']) {
    expect(() => source({ ...env, GITHUB_EVENT_NAME: name }, event, version, cli)).toThrow();
  }
  expect(() => source(env, {}, version, cli)).toThrow();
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
      const result = answers[path.replace('repos/owner/project/', '')];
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

it('requires exactly three matching packages and their checksums', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stb-release-'));
  try {
    const hash = createHash('sha256').update('test').digest('hex');
    for (const suffix of ['darwin-arm64.dmg', 'win32-x64.zip', 'win32-x64-Setup.exe']) {
      const name = 'session-to-bot-1.2.3-' + suffix;
      writeFileSync(join(dir, name), 'test');
      writeFileSync(join(dir, name + '.sha256'), hash + '  ' + name + '\n');
    }
    expect(await assets(dir, version)).toHaveLength(6);
    await expect(assets(dir, '1.2.4')).rejects.toThrow();
    writeFileSync(join(dir, 'previous.exe'), 'old');
    await expect(assets(dir, version)).rejects.toThrow();
    rmSync(join(dir, 'previous.exe'));
    const zip = join(dir, 'session-to-bot-1.2.3-win32-x64.zip');
    writeFileSync(zip, 'bad');
    await expect(assets(dir, version)).rejects.toThrow('Invalid checksum');
    rmSync(zip);
    await expect(assets(dir, version)).rejects.toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('only creates a new draft and checks the uploaded asset digest', () => {
  const ref = { tag, sha, repo, checks: 'checks' };
  const file = { name: 'setup.exe', size: 20, digest: 'sha256:abc' };
  const result = {
    tag_name: tag,
    draft: true,
    html_url: 'draft',
    assets: [{ ...file, state: 'uploaded' }],
  };
  const existing = vi.fn(() => '12');
  expect(() => draft(ref, [file], 'run', existing)).toThrow('already exists');
  expect(existing).toHaveBeenCalledTimes(1);
  function create() {
    const cli = vi
      .fn()
      .mockReturnValueOnce('')
      .mockReturnValueOnce('draft')
      .mockReturnValueOnce('12')
      .mockReturnValueOnce(JSON.stringify(result));
    const url = draft(ref, [file], 'run', cli);
    expect(cli.mock.calls[1]).toEqual(
      expect.arrayContaining(['create', tag, '--draft', '--verify-tag', sha]),
    );
    return url;
  }
  expect(create()).toBe('draft');
  result.assets[0].digest = null;
  expect(create).toThrow('Invalid remote asset');
});
