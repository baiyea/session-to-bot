import { expect, it } from 'vitest'
import { assessDesktopReadiness, desktopQueuePolicy, verifyTurnPolicy } from './desktop-readiness.js'

it('rejects stale process and policy proofs and accepts a process started after the policy', () => {
  expect(assessDesktopReadiness({ policyModifiedAt: 1500, desktopStartedAt: 1000, writerStartedAt: 2000 })).toBe('policy_unverified')
  expect(assessDesktopReadiness({ policyModifiedAt: 1500, desktopStartedAt: 2000, writerStartedAt: 1000 })).toBe('policy_unverified')
  expect(assessDesktopReadiness({ policyModifiedAt: 1500, desktopStartedAt: 2000, writerStartedAt: 3000 })).toBe('ready')
  expect(desktopQueuePolicy('/project')).toContain('":slash_tmp" = "deny"')
})

it('requires the exact managed read scope for the turn', () => {
  const entries = [
    ...['root', 'tmpdir', 'slash_tmp'].map(kind => ({ path: { type: 'special', value: { kind } }, access: 'deny' })),
    { path: { type: 'special', value: { kind: 'minimal' } }, access: 'read' },
    { path: { type: 'path', path: '/project' }, access: 'read' },
    { path: { type: 'path', path: '/codex/tmp/arg0-macos/codex-arg0id' }, access: 'read' },
  ]
  const event = { type: 'turn_context', timestamp: '', payload: {
    cwd: '/project', approval_policy: 'never', sandbox_policy: { type: 'read-only' },
    permission_profile: { type: 'managed', network: 'restricted', file_system: { type: 'restricted', entries } },
  } }
  expect(verifyTurnPolicy(event, '/project', '/codex')).toBe(true)
  entries.push({ path: { type: 'path', path: '/codex/memories' }, access: 'read' })
  expect(verifyTurnPolicy(event, '/project', '/codex')).toBe(false)
  entries.pop()
  entries.shift()
  expect(verifyTurnPolicy(event, '/project', '/codex')).toBe(false)
})
