import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { createRuntime } from './runtime.js'
import { openStore } from './store.js'
import type { ProvisioningInvitation, SessionSummary } from './contracts.js'

const workspaceSession: SessionSummary = { agent: 'codex', sessionId: 'existing', cwd: '/work', title: '检查发布' }

it('keeps the robot binding and routes management input to its isolated project thread', async () => {
  const store = openStore(':memory:')
  try {
    const binding = store.bindSession('robot', workspaceSession)
    const project = { ...workspaceSession, sessionId: 'project-fork' }
    const agent = {
      fork: vi.fn(async () => project.sessionId),
      continueSession: vi.fn(async () => ({ kind: 'completed', text: 'from project' } as const)),
    }
    const runtime = createRuntime({
      store, agent: { listSessions: async () => [workspaceSession], continueSession: async () => ({ kind: 'session_in_use' }) },
      projectAgent: agent,
      credentials: { get: async () => null, set: async () => {}, delete: async () => {} },
      openWeb: async () => new URL('http://127.0.0.1'),
    })
    await expect(runtime.handle({ command: 'setExecutionMode', robotId: 'robot', bindingId: binding.id,
      expectedRevision: 0, mode: 'project', acceptSharedContext: true })).resolves.toMatchObject({ ok: true })
    expect(store.getRobotBinding('robot')).toMatchObject({
      id: binding.id, session: { sessionId: workspaceSession.sessionId, cwd: workspaceSession.cwd }, projectSessionId: project.sessionId,
    })
    await expect(runtime.handle({ command: 'runProjectTurn', key: workspaceSession, text: 'test' }))
      .resolves.toMatchObject({ ok: true, data: { kind: 'completed', text: 'from project' } })
    expect(agent.continueSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: project.sessionId }), 'test', expect.any(AbortSignal))
  } finally { store.close() }
})

function workspaceRuntime(store: ReturnType<typeof openStore>, listSessions = async () => [workspaceSession]) {
  return createRuntime({
    store, agent: { listSessions, continueSession: async () => ({ kind: 'failed' }) },
    credentials: { get: async () => null, set: async () => {}, delete: async () => {} },
    openWeb: async () => new URL('http://127.0.0.1'),
  })
}

it('shows a binding if its agent is unavailable and reports robot status independently', async () => {
  const store = openStore(':memory:')
  try {
    store.addRobot({ id: 'robot', name: '检查助手' }, 'account')
    store.bindSession('robot', workspaceSession)
    const runtime = workspaceRuntime(store, async () => { throw new Error('offline') })
    await expect(runtime.handle({ command: 'listWorkspaceSessions', agent: 'codex' }))
      .resolves.toMatchObject({ ok: true, data: { unavailable: true, items: [
        { sessionId: 'existing', binding: { robotName: '检查助手' } },
      ] } })
    await expect(runtime.handle({ command: 'getSessionWorkspace', key: workspaceSession }))
      .resolves.toMatchObject({ ok: true, data: { agentStatus: 'unavailable', binding: { status: 'stopped' } } })
  } finally { store.close() }
})

it('binds an existing robot without a chat and revokes the robot binding from the same API', async () => {
  const store = openStore(':memory:')
  try {
    const robot = { id: 'robot', name: 'Existing robot' }
    const runtime = workspaceRuntime(store)
    const request = { command: 'bind', binding: { robotId: robot.id, session: workspaceSession } } as const
    await expect(runtime.handle(request)).resolves.toMatchObject({ ok: false, code: 'not_found' })
    store.addRobot(robot, 'account')
    expect(store.listChats()).toEqual([])
    await expect(runtime.handle(request)).resolves.toMatchObject({ ok: true, data: { robotId: robot.id } })
    const binding = store.getRobotBinding(robot.id)!
    await expect(runtime.handle({ command: 'listBindings' })).resolves.toEqual({ ok: true, data: [binding] })
    await expect(runtime.handle({ command: 'unbind', robotId: robot.id })).resolves.toMatchObject({ ok: true })
    expect(store.getRobotBinding(robot.id)).toBeUndefined()
  } finally { store.close() }
})

it('keeps a replacement binding when the user confirmed an earlier one', async () => {
  const store = openStore(':memory:')
  try {
    const robotId = 'robot'
    const earlier = store.bindSession(robotId, workspaceSession)
    store.unbindSession(robotId)
    const replacement = store.bindSession(robotId, { agent: 'codex', sessionId: 'replacement', cwd: workspaceSession.cwd })
    const runtime = workspaceRuntime(store)
    await expect(runtime.handle({ command: 'unbind', robotId, bindingId: earlier.id }))
      .resolves.toMatchObject({ ok: false, code: 'binding_changed' })
    expect(store.getRobotBinding(robotId)).toEqual(replacement)
    await expect(runtime.handle({ command: 'unbind', robotId, bindingId: replacement.id })).resolves.toMatchObject({ ok: true })
    expect(store.getRobotBinding(robotId)).toBeUndefined()
  } finally { store.close() }
})

it('returns only the active binding history through the control API', async () => {
  const store = openStore(':memory:')
  try {
    const chat = { robotId: 'robot', chatId: 'chat' }
    const incoming = (text: string) => ({
      chat, chatName: '单聊', senderId: 'owner', senderName: 'Owner', messageId: text, text,
      replyTarget: { type: 'direct' as const, id: 'owner' },
    })
    store.bindSession(chat.robotId, workspaceSession)
    store.accept(incoming('old'))
    store.unbindSession(chat.robotId)
    const runtime = workspaceRuntime(store)
    await expect(runtime.handle({ command: 'listRobotMessages', key: workspaceSession }))
      .resolves.toMatchObject({ ok: true, data: { items: [] } })
    store.bindSession(chat.robotId, workspaceSession)
    store.accept(incoming('recent'))
    await expect(runtime.handle({ command: 'listRobotMessages', key: workspaceSession }))
      .resolves.toMatchObject({ ok: true, data: {
        bindingId: store.getSessionBinding(workspaceSession)!.id,
        items: [expect.objectContaining({ text: 'recent' })],
      } })
  } finally { store.close() }
})

it('keeps the title and busy status of an active Codex session', async () => {
  const store = openStore(':memory:')
  try {
    const active = { ...workspaceSession, availability: 'busy' as const }
    const runtime = workspaceRuntime(store, async () => [active])
    await expect(runtime.handle({ command: 'listWorkspaceSessions', agent: 'codex' }))
      .resolves.toMatchObject({ ok: true, data: { items: [{ title: active.title }] } })
    await expect(runtime.handle({ command: 'getSessionWorkspace', key: active }))
      .resolves.toMatchObject({ ok: true, data: { agentStatus: 'busy' } })
  } finally { store.close() }
})

it('stores DingTalk credentials separately and resumes the pending task only on its original session', async () => {
  const store = openStore(':memory:')
  let confirm!: (receipt: { appKey: string; appSecret: string }) => void
  const receipt = new Promise<{ appKey: string; appSecret: string }>(resolve => { confirm = resolve })
  const set = vi.fn(async () => {})
  const runtime = createRuntime({
    store, credentials: { get: async () => null, set, delete: async () => {} },
    agent: { listSessions: async () => [workspaceSession], continueSession: async () => ({ kind: 'failed' }) },
    openWeb: async () => new URL('http://127.0.0.1'),
    provisioner: {
      begin: async () => ({
        verificationUrl: 'https://open-dev.dingtalk.com/openapp/registration/openClaw',
        expiresAt: Date.now() + 30_000, deviceCode: 'private device', intervalMs: 2_000,
      }),
      waitForRobot: () => receipt,
    },
  })
  try {
    const key = { agent: workspaceSession.agent, sessionId: workspaceSession.sessionId }
    const response = await runtime.handle({ command: 'startProvisioning', channel: 'dingtalk', key })
    expect(response.ok).toBe(true)
    if (!response.ok) throw new Error(response.message)
    const invitation = response.data as ProvisioningInvitation
    await expect(runtime.handle({ command: 'getSessionWorkspace', key }))
      .resolves.toMatchObject({ ok: true, data: { provisioning: { id: invitation.id } } })
    confirm({ appKey: 'private-app', appSecret: 'credential-only' })
    await vi.waitFor(async () => {
      const status = await runtime.handle({ command: 'provisioningStatus', id: invitation.id })
      expect(status).toMatchObject({ ok: true, data: { state: 'bound', binding: { session: key } } })
      expect(JSON.stringify(status)).not.toContain('credential-only')
    })
    const stored = store.getSessionBinding(key)!
    expect(set).toHaveBeenCalledWith(stored.robotId, { appKey: 'private-app', appSecret: 'credential-only' })
    await expect(runtime.handle({ command: 'getSessionWorkspace', key }))
      .resolves.toMatchObject({ ok: true, data: { binding: { id: stored.id } } })
    await expect(runtime.handle({ command: 'startProvisioning', channel: 'dingtalk', key }))
      .resolves.toMatchObject({ ok: false, code: 'binding_conflict' })
  } finally { confirm({ appKey: 'private-app', appSecret: 'credential-only' }); await runtime.stop(); store.close() }
})

it.each([false, true])('recovers a confirmed robot after daemon restart (already configured: %s)', async alreadyConfigured => {
  const store = openStore(':memory:')
  const robot = { id: 'manual-robot', name: 'Manual robot' }
  const chat = { robotId: robot.id, chatId: 'direct' }
  store.addRobot(robot, 'manual-account')
  store.accept({
    chat, chatName: 'Direct', senderId: 'owner', senderName: 'Owner', messageId: 'discovery',
    text: 'discover', replyTarget: { type: 'direct', id: 'owner' },
  })
  let confirm!: (receipt: { appKey: string; appSecret: string }) => void
  const waitForRobot = new Promise<{ appKey: string; appSecret: string }>(resolve => { confirm = resolve })
  const entries = new Map<string, { appKey: string; appSecret: string }>()
  if (alreadyConfigured) {
    store.addRobot({ id: 'existing-scan-robot', name: 'Existing robot' }, createHash('sha256').update('new-app').digest('hex'))
    entries.set('existing-scan-robot', { appKey: 'new-app', appSecret: 'old-secret' })
  }
  const begin = vi.fn(async () => ({
    verificationUrl: 'https://open-dev.dingtalk.com/openapp/registration/openClaw',
    expiresAt: Date.now() + 30_000, deviceCode: 'device', intervalMs: 2_000,
  }))
  const options: Parameters<typeof createRuntime>[0] = {
    store,
    credentials: {
      get: async id => entries.get(id) ?? null,
      set: async (id, secret) => { entries.set(id, secret) },
      delete: async id => { entries.delete(id) },
    },
    agent: { listSessions: async () => [workspaceSession], continueSession: async () => ({ kind: 'failed' }) },
    openWeb: async () => new URL('http://127.0.0.1'),
    provisioner: { begin, waitForRobot: () => waitForRobot },
  }
  let runtime = createRuntime(options)
  const key = { agent: workspaceSession.agent, sessionId: workspaceSession.sessionId }
  const start = { command: 'startProvisioning', channel: 'dingtalk', key } as const
  try {
    const write = vi.spyOn(store, 'provisionRobot').mockImplementationOnce(() => { throw new Error('disk unavailable') })
    const response = await runtime.handle(start)
    if (!response.ok) throw new Error(response.message)
    const { id } = response.data as ProvisioningInvitation
    await expect(runtime.handle({ command: 'bind', binding: { robotId: robot.id, session: key } }))
      .resolves.toMatchObject({ ok: false, code: 'provisioning_pending' })
    confirm({ appKey: 'new-app', appSecret: 'new-secret' })
    await vi.waitFor(async () => {
      expect(await runtime.handle({ command: 'provisioningStatus', id }))
        .toMatchObject({ ok: true, data: { state: 'failed', retryable: true } })
    })
    await runtime.stop()
    runtime = createRuntime(options)
    const resumed = await runtime.handle(start)
    if (!resumed.ok) throw new Error(resumed.message)
    await vi.waitFor(() => expect(store.getSessionBinding(key)).toBeDefined())
    const bound = store.getSessionBinding(key)!
    if (alreadyConfigured) expect(bound.robotId).toBe('existing-scan-robot')
    expect(store.pendingRegistrationId(key)).toBeUndefined()
    expect(entries.get(bound.robotId)).toEqual({ appKey: 'new-app', appSecret: 'new-secret' })
    expect(begin).toHaveBeenCalledOnce()
    expect(entries.size).toBe(1)
    expect(write).toHaveBeenCalledTimes(2)
  } finally { confirm({ appKey: 'new-app', appSecret: 'new-secret' }); await runtime.stop(); store.close() }
})

it('allows a fresh scan after an occupied robot is selected without disturbing its existing binding', async () => {
  const store = openStore(':memory:')
  const occupied = { ...workspaceSession, sessionId: 'occupied' }
  const bot = { id: 'occupied-robot', name: 'Existing robot' }
  store.addRobot(bot, createHash('sha256').update('occupied-app').digest('hex'))
  store.bindSession(bot.id, occupied)
  const original = store.getRobotBinding(bot.id)
  const waitForRobot = vi.fn()
    .mockResolvedValueOnce({ appKey: 'occupied-app', appSecret: 'occupied-secret' })
    .mockResolvedValueOnce({ appKey: 'new-app', appSecret: 'new-secret' })
  const runtime = createRuntime({
    store, credentials: { get: async () => null, set: async () => {}, delete: async () => {} },
    agent: { listSessions: async () => [workspaceSession, occupied], continueSession: async () => ({ kind: 'failed' }) },
    openWeb: async () => new URL('http://127.0.0.1'),
    provisioner: {
      begin: async () => ({
        verificationUrl: 'https://open-dev.dingtalk.com/openapp/registration/openClaw',
        expiresAt: Date.now() + 30_000, deviceCode: 'device', intervalMs: 2_000,
      }),
      waitForRobot,
    },
  })
  const start = { command: 'startProvisioning', channel: 'dingtalk', key: workspaceSession } as const
  try {
    const first = await runtime.handle(start)
    if (!first.ok) throw new Error(first.message)
    const invitation = first.data as ProvisioningInvitation
    await vi.waitFor(async () => {
      expect(await runtime.handle({ command: 'provisioningStatus', id: invitation.id }))
        .toMatchObject({ ok: true, data: { state: 'failed', retryable: false } })
    })
    const second = await runtime.handle(start)
    if (!second.ok) throw new Error(second.message)
    expect((second.data as ProvisioningInvitation).id).not.toBe(invitation.id)
    await vi.waitFor(() => expect(store.getSessionBinding(workspaceSession)).toBeDefined())
    expect(store.getRobotBinding(bot.id)).toEqual(original)
    expect(waitForRobot).toHaveBeenCalledTimes(2)
  } finally { await runtime.stop(); store.close() }
})

it('preserves a robot identity while permitting secret rotation', async () => {
  const store = openStore(':memory:')
  try {
    const chat = { robotId: 'bot', chatId: 'chat' }
    store.addRobot({ id: chat.robotId, name: 'Old' }, createHash('sha256').update('existing').digest('hex'))
    const oldBinding = store.bindSession(chat.robotId, { agent: 'codex', sessionId: 'existing', cwd: process.cwd() })
    const credentials = { get: vi.fn(async () => ({ appKey: 'existing', appSecret: 'old' })), set: vi.fn(async () => {}), delete: vi.fn(async () => {}) }
    const runtime = createRuntime({
      credentials, store,
      agent: { listSessions: async () => [], continueSession: async () => ({ kind: 'failed' }) },
      openWeb: async () => new URL('http://127.0.0.1'),
    })
    const robot = { id: chat.robotId, name: 'New', appSecret: 'rotated' }
    await expect(runtime.handle({ command: 'saveRobot', robot: { ...robot, appKey: 'other' } }))
      .resolves.toMatchObject({ ok: false, code: 'robot_identity_changed' })
    expect(credentials.set).not.toHaveBeenCalled()
    await expect(runtime.handle({ command: 'saveRobot', robot: { ...robot, appKey: 'existing' } })).resolves.toMatchObject({ ok: true })
    expect(store.getRobotBinding(chat.robotId)).toEqual(oldBinding)
  } finally { store.close() }
})
it('keeps the current binding if the target became unavailable', async () => {
  const store = openStore(':memory:')
  try {
    store.addRobot({ id: 'robot', name: 'Robot' }, 'account')
    const previous = store.bindSession('robot', { agent: 'codex', cwd: workspaceSession.cwd, sessionId: 'previous' })
    const runtime = workspaceRuntime(store, async () => [{ ...workspaceSession, availability: 'unavailable' as const }])
    await expect(runtime.handle({ command: 'bind', binding: { robotId: 'robot', session: workspaceSession } }))
      .resolves.toMatchObject({ ok: false })
    expect(store.getRobotBinding('robot')).toEqual(previous)
  } finally { store.close() }
})

it.each(['busy', 'unavailable', 'missing', 'confirmed', 'repeat', 'cancelled'] as const)(
  'checks the selected session throughout QR setup (%s)', async scenario => {
    const store = openStore(':memory:')
    let listed = [workspaceSession]
    const receipt = { appKey: 'demo', appSecret: 'private' }
    let confirm!: () => void
    const first = new Promise<typeof receipt>(resolve => { confirm = () => resolve(receipt) })
    const begin = vi.fn(async () => ({
      verificationUrl: 'https://example.org', deviceCode: 'test', intervalMs: 1000, expiresAt: Date.now() + 30_000,
    }))
    const save = vi.fn(async () => {})
    const runtime = createRuntime({
      store, credentials: { get: async () => null, set: save, delete: async () => {} },
      agent: { listSessions: async () => listed, continueSession: async () => ({ kind: 'failed' }) },
      openWeb: async () => new URL('http://127.0.0.1'),
      provisioner: { begin, waitForRobot: () => first },
    })
    const start = { command: 'startProvisioning', channel: 'dingtalk', key: workspaceSession } as const
    try {
      await runtime.handle({ command: 'listWorkspaceSessions', agent: 'codex' })
      if (scenario === 'busy' || scenario === 'unavailable' || scenario === 'missing') {
        listed = scenario === 'missing' ? [] : [{ ...workspaceSession, availability: scenario }]
        expect(await runtime.handle(start)).toMatchObject({ ok: false, code: 'not_found' })
        expect(store.pendingRegistrationId(workspaceSession)).toBeFalsy()
        expect(begin).not.toHaveBeenCalled()
        return
      }
      const response = await runtime.handle(start)
      if (!response.ok) throw new Error(response.message)
      const { id } = response.data as ProvisioningInvitation
      const status = () => runtime.handle({ command: 'provisioningStatus', id })
      if (scenario === 'cancelled') {
        const cancel = () => runtime.handle({ command: 'cancelProvisioning', id })
        expect(await cancel()).toMatchObject({ data: { state: 'cancelled' } })
        const next = await runtime.handle(start)
        expect(next).not.toMatchObject({ data: { id } })
        expect(await status()).toMatchObject({ ok: true, data: { state: 'expired' } })
        expect(await cancel()).toMatchObject({ ok: true, data: { state: 'expired' } })
        return
      }
      if (scenario === 'confirmed') listed = []
      confirm()
      if (scenario === 'confirmed') {
        await vi.waitFor(async () => expect(await status()).toMatchObject({ data: { state: 'failed', retryable: true } }))
        expect(store.getSessionBinding(workspaceSession)).toBeUndefined()
        expect(save).toHaveBeenCalledWith(store.pendingRegistrationId(workspaceSession), receipt)
        listed = [workspaceSession]
        expect(await runtime.handle(start)).toMatchObject({ ok: true, data: { id } })
      }
      await vi.waitFor(async () => expect(await status()).toMatchObject({ data: { state: 'bound' } }))
      if (scenario === 'repeat') {
        const link = store.getSessionBinding(workspaceSession)!
        await runtime.handle({ command: 'unbind', robotId: link.robotId, bindingId: link.id })
        const next = await runtime.handle(start)
        expect(next.ok && (next.data as ProvisioningInvitation).id).toEqual(expect.any(String))
        expect(begin).toHaveBeenCalledTimes(2)
        expect(next).not.toMatchObject({ data: { id } })
      }
    } finally { confirm(); await runtime.stop(); store.close() }
  },
)

it('rejects a changed project directory at binding time', async () => {
  const store = openStore(':memory:')
  try {
    store.addRobot({ id: 'r', name: '助手' }, 'test')
    const runtime = workspaceRuntime(store)
    const binding = { robotId: 'r', session: workspaceSession, expectedCwd: '/previous' }
    expect(await runtime.handle({ command: 'bind', binding })).toMatchObject({ ok: false, code: 'session_changed' })
    expect(store.getRobotBinding('r')).toBeUndefined()
  } finally { store.close() }
})
