import { expect, it } from 'vitest';
import { posixPath } from '../../lib/path.js';
import {
  assessDesktopReadiness,
  desktopQueuePolicy,
  verifyTurnPolicy,
} from './desktop-readiness.js';

it('rejects stale process and policy proofs and accepts a process started after the policy', () => {
  expect(
    assessDesktopReadiness({
      policyModifiedAt: 1500,
      desktopStartedAt: 1000,
      writerStartedAt: 2000,
    }),
  ).toBe('policy_unverified');
  expect(
    assessDesktopReadiness({
      policyModifiedAt: 1500,
      desktopStartedAt: 2000,
      writerStartedAt: 1000,
    }),
  ).toBe('policy_unverified');
  expect(
    assessDesktopReadiness({
      policyModifiedAt: 1500,
      desktopStartedAt: 2000,
      writerStartedAt: 3000,
    }),
  ).toBe('ready');
  expect(desktopQueuePolicy(posixPath('/project'))).toContain('":slash_tmp" = "deny"');
});

it('requires the exact managed read scope for the turn', () => {
  const cwd = posixPath('/project');
  const home = posixPath('/codex');
  const entries = [
    ...['root', 'tmpdir', 'slash_tmp'].map(kind => ({
      path: { type: 'special', value: { kind } },
      access: 'deny',
    })),
    { path: { type: 'special', value: { kind: 'minimal' } }, access: 'read' },
    { path: { type: 'path', path: '/project' }, access: 'read' },
    { path: { type: 'path', path: '/codex/tmp/arg0-macos/codex-arg0id' }, access: 'read' },
  ];
  const event = {
    type: 'turn_context',
    timestamp: '',
    payload: {
      cwd: '/project',
      approval_policy: 'never',
      sandbox_policy: { type: 'read-only' },
      permission_profile: {
        type: 'managed',
        network: 'restricted',
        file_system: { type: 'restricted', entries },
      },
    },
  };
  expect(verifyTurnPolicy(event, cwd, home)).toBe(true);
  for (const path of [
    '/codex/tmp/arg0-macos-other/codex-arg0id',
    '/codex/tmp/arg0-macos/codex-arg0id/child',
    '/codex/tmp/arg0-macos/codex-arg0id/../other',
    '/codex/tmp/arg0-macos/codex-arg0',
    String.raw`\codex\tmp\arg0-macos\codex-arg0id`,
  ]) {
    entries.push({ path: { type: 'path', path }, access: 'read' });
    expect(verifyTurnPolicy(event, cwd, home), path).toBe(false);
    entries.pop();
  }
  entries.push({ path: { type: 'path', path: '/codex/memories' }, access: 'read' });
  expect(verifyTurnPolicy(event, cwd, home)).toBe(false);
  entries.pop();
  entries.shift();
  expect(verifyTurnPolicy(event, cwd, home)).toBe(false);
});
