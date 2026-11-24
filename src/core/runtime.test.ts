import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { createRuntime } from './runtime.js'
import { openStore } from './store.js'

it('preserves a robot identity while permitting secret rotation', async () => {
  const store = openStore(':memory:')
  try {
    const chat = { robotId: 'bot', chatId: 'chat' }
    store.addRobot({ id: chat.robotId, name: 'Old' }, createHash('sha256').update('existing').digest('hex'))
    const oldBinding = store.bind(chat, { agent: 'codex', sessionId: 'existing', cwd: process.cwd() }, ['member'])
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
    expect(store.getBinding(chat)).toEqual(oldBinding)
  } finally { store.close() }
})
