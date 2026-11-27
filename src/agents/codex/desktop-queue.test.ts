import { expect, it, vi } from 'vitest'
import { createDesktopQueue } from './desktop-queue.js'
import type { Rpc } from './app-server.js'

const ref = { session: { agent: 'codex' as const, sessionId: 'session', cwd: '/project' }, clientUserMessageId: 'ours' }
const signal = new AbortController().signal

function fixture(respond: Rpc['request']) {
  const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
    if (method === 'configRequirements/read') return { requirements: {
      allowedPermissionProfiles: { 'stb-desktop-shared': true }, defaultPermissions: 'stb-desktop-shared',
      allowedApprovalPolicies: ['never'], allowedWebSearchModes: ['disabled'], allowManagedHooksOnly: true,
      allowBrowserAndComputerUse: false, allowRemoteControl: false, featureRequirements: { plugins: false, memories: false },
    } }
    if (method === 'thread/read') return { thread: { id: 'session', cwd: '/project' } }
    if (method === 'thread/turns/list' && params.itemsView === 'summary') return { data: [] }
    return respond(method, params)
  })
  const close = vi.fn()
  const rpc: Rpc = { request, close, notify: vi.fn(), respond: vi.fn(), reject: vi.fn(), onMessage: vi.fn(), onClose: vi.fn() }
  const adapter = createDesktopQueue('codex', async () => 'ready', () => rpc)
  return { adapter, request, close }
}

it('checks the current binding again before submitting', async () => {
  const { adapter, request, close } = fixture(async () => ({}))
  expect(await adapter.submit(ref, 'text', () => false, signal)).toEqual({ kind: 'blocked', readiness: 'revoked' })
  expect(request.mock.calls.some(([method]) => method === 'thread/queue/add')).toBe(false)
  expect(close).toHaveBeenCalledOnce()
})

it('uses the client message ID and rejects a reply shared by two user items', async () => {
  const origin = { type: 'userMessage', clientId: 'ours' }
  const answer = { type: 'agentMessage', phase: 'final_answer', text: 'answer' }
  const turns = [{ id: 'other', status: 'completed', items: [{ ...origin, clientId: 'desktop' }, answer] },
    { id: 'one', status: 'completed', items: [origin, answer] }]
  const { adapter } = fixture(async method => method === 'thread/turns/list' ? { data: turns, nextCursor: null } : {})
  expect(await adapter.observe(ref, signal)).toEqual({ kind: 'completed', turnId: 'one', text: 'answer' })
  turns[1].items.push({ ...origin, clientId: 'desktop' })
  expect(await adapter.observe(ref, signal)).toEqual({ kind: 'unresolved' })
})

it('treats a lost response after submission as uncertain', async () => {
  const { adapter } = fixture(async method => {
    if (method === 'thread/queue/add') throw new Error('closed after send')
    return {}
  })
  expect(await adapter.submit(ref, 'text', () => true, signal)).toEqual({ kind: 'uncertain' })
})

it('only withdraws the exact queue item and verifies the receipt', async () => {
  const { adapter, request } = fixture(async method => {
    if (method === 'thread/queue/list') return { data: [{ id: 'queue-id', clientUserMessageId: 'ours' }], nextCursor: null }
    return { deleted: false }
  })
  expect(await adapter.withdraw({ ...ref, queueItemId: 'other' }, signal)).toBe('unconfirmed')
  expect(request.mock.calls.some(([method]) => method === 'thread/queue/delete')).toBe(false)
  expect(await adapter.withdraw(ref, signal)).toBe('unconfirmed')
  expect(request).toHaveBeenCalledWith('thread/queue/delete', { threadId: 'session', queuedSubmissionId: 'queue-id' })
})
