import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim();

export function source(env, event, version, cli = gh) {
  const { GITHUB_REF_NAME: tag, GITHUB_SHA: sha, GITHUB_REPOSITORY: repo } = env;
  assert(env.GITHUB_EVENT_NAME === 'push' && event.created === true && !event.deleted);
  assert.equal(env.GITHUB_REF, `refs/tags/${tag}`);
  assert.match(tag, /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.equal(tag, `v${version}`, 'Tag must match package.json');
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

export async function assets(directory, version) {
  const packages = ['darwin-arm64.dmg', 'win32-x64.zip', 'win32-x64-Setup.exe'].map(
    suffix => `session-to-bot-${version}-${suffix}`,
  );
  const names = packages.flatMap(name => [name, name + '.sha256']);
  assert.deepEqual(readdirSync(directory).sort(), names.sort(), 'Unexpected release file set');
  const files = [];
  for (const name of names) {
    const path = join(directory, name);
    const stat = lstatSync(path);
    assert(stat.isFile() && stat.size > 0, `Invalid file ${name}`);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    files.push({ name, size: stat.size, digest: 'sha256:' + hash.digest('hex') });
  }
  for (const { name, digest } of files.filter(f => packages.includes(f.name))) {
    assert.equal(
      readFileSync(join(directory, name + '.sha256'), 'utf8'),
      `${digest.slice(7)}  ${name}\n`,
      `Invalid checksum for ${name}`,
    );
  }
  return files;
}

export function draft({ tag, sha, repo, checks }, files, runUrl, cli = gh) {
  // List with the write token so existing drafts are visible too. API errors must stop creation.
  const releases = `repos/${repo}/releases`;
  const find = () =>
    cli('api', '--paginate', releases, '--jq', `.[] | select(.tag_name == "${tag}") | .id`);
  assert.equal(find(), '', 'Release already exists. Inspect it manually.');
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

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const { version } = JSON.parse(readFileSync('package.json'));
  const mode = process.argv[2];
  if (mode === 'assets') {
    console.table(await assets('release', version));
  } else {
    assert(['source', 'draft'].includes(mode));
    const env = process.env;
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH));
    const files = mode === 'draft' ? await assets('release', version) : null;
    const ref = source(env, event, version);
    console.log(ref);
    if (files) {
      const runUrl = `${env.GITHUB_SERVER_URL}/${ref.repo}/actions/runs/${env.GITHUB_RUN_ID}`;
      const url = draft(ref, files, runUrl);
      appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `[Verified draft ${ref.tag}](${url}) for ${ref.sha}\n`,
      );
    }
  }
}
