import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function docsOnly(paths) {
  if (!paths.endsWith('\0')) return false;
  return paths
    .slice(0, -1)
    .split('\0')
    .every(
      path =>
        /^(?:README\.md|AGENTS\.md|\.github\/pull_request_template\.md|docs\/.+\.md)$/.test(path) &&
        !/(?:^|\/)(?:fixtures?|samples?|examples?)(?:\/|$)/i.test(path),
    );
}

export function accepted(needs) {
  const build = needs.scope?.outputs?.build;
  if (needs.scope?.result !== 'success' || !['true', 'false'].includes(build)) return false;
  const expected = build === 'true' ? 'success' : 'skipped';
  return ['dist', 'baseline', 'verify-mac', 'verify-installer'].every(
    key => needs[key]?.result === expected,
  );
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv[2] === 'scope') {
    // Compare the PR's synthetic merge to its first parent. Keep both sides of renames.
    let build = true;
    if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
      const diff = execFileSync('git', [
        'diff',
        '--name-only',
        '-z',
        '--no-renames',
        'HEAD^1',
        'HEAD',
        '--',
      ]);
      build = !docsOnly(diff.toString());
    }
    console.log(
      build ? 'Full desktop verification required' : 'Documentation only: skip packaging',
    );
    appendFileSync(process.env.GITHUB_OUTPUT, `build=${build}\n`);
  } else if (process.argv[2] === 'verify') {
    const needs = JSON.parse(process.env.NEEDS);
    console.log(needs);
    if (!accepted(needs)) throw new Error('Package verification incomplete');
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      needs.scope.outputs.build === 'true'
        ? 'Both desktop packages verified.\n'
        : 'Documentation only. Packaging skipped.\n',
    );
  } else throw new Error('Expected scope or verify');
}
