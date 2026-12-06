import { expect, it } from 'vitest';
import { docsOnly, accepted } from './package-check.mjs';

it('allows only known documentation, including deleted or renamed paths', () => {
  expect(docsOnly('README.md\0docs/github-pr.md\0docs/design/Plan/today.md\0')).toBe(true);
  for (const paths of [
    '',
    'README.md',
    'docs/design/workspace.html\0',
    'docs/fixtures/example.md\0',
    'src/index.ts\0docs/index.md\0',
    'scripts/windows-setup.nsi\0',
    '.github/workflows/dist.yml\0',
    'pnpm-lock.yaml\0',
    '.node-version\0',
    'new.config\0',
    'unknown\nREADME.md\0',
  ])
    expect(docsOnly(paths)).toBe(false);
});

it('requires all expected jobs, including the scope decision', () => {
  const needs = Object.fromEntries(
    ['dist', 'baseline', 'verify-mac', 'verify-installer'].map(key => [key, { result: 'success' }]),
  );
  needs.scope = { result: 'success', outputs: { build: 'true' } };
  expect(accepted(needs)).toBe(true);
  for (const result of ['failure', 'cancelled', 'skipped', undefined])
    expect(accepted({ ...needs, 'verify-installer': { result } })).toBe(false);
  expect(accepted({ ...needs, scope: { result: 'failure' } })).toBe(false);
  delete needs.dist;
  expect(accepted(needs)).toBe(false);
  for (const key of ['dist', 'baseline', 'verify-mac', 'verify-installer'])
    needs[key] = { result: 'skipped' };
  needs.scope.outputs.build = 'false';
  expect(accepted(needs)).toBe(true);
  delete needs.scope.outputs.build;
  expect(accepted(needs)).toBe(false);
});
