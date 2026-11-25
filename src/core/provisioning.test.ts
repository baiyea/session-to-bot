import { afterEach, expect, it, vi } from 'vitest'
import type { SessionRef } from './contracts.js'
import { createProvisioning, type RobotReceipt } from './provisioning.js'

const session: SessionRef = { agent: 'codex', sessionId: 'first', cwd: '/work' }
const receipt: RobotReceipt = { appKey: 'app', appSecret: 'private' }

function fixture(expiresIn = 30_000) {
  let confirm!: (receipt: RobotReceipt) => void
  const confirmed = new Promise<RobotReceipt>(resolve => { confirm = resolve })
  const provider = {
    begin: vi.fn(async () => ({
      verificationUrl: 'https://open-dev.dingtalk.com/openapp/registration/openClaw',
      expiresAt: Date.now() + expiresIn, deviceCode: 'device-private', intervalMs: 2_000,
    })),
    waitForRobot: vi.fn(() => confirmed),
  }
  const persist = vi.fn(async (id: string, session: SessionRef, _receipt: RobotReceipt) => ({ id, robotId: id, session }))
  return { provisioning: createProvisioning(provider, persist), provider, persist, confirm }
}

afterEach(() => vi.useRealTimers())

it('deduplicates concurrent starts and keeps device codes private', async () => {
  const { provisioning, provider } = fixture()
  const [a, b] = await Promise.all([provisioning.start(session), provisioning.start(session)])
  expect(a).toEqual(b)
  expect(provider.begin).toHaveBeenCalledTimes(1)
  expect(a).toEqual({
    id: expect.any(String), verificationUrl: expect.any(String),
    expiresAt: expect.any(Number), qrCode: expect.stringMatching(/^data:image\/png;base64,/),
  })
  provisioning.cancel(a.id)
})

it('binds the initiating session even when a different session starts onboarding', async () => {
  const { provisioning, persist, confirm } = fixture()
  const a = await provisioning.start(session)
  const key = { ...session, sessionId: 'second' }
  await provisioning.start(key)
  confirm(receipt)
  await vi.waitFor(() => expect(provisioning.status(a.id)).toMatchObject({ state: 'bound', binding: { session } }))
  expect(persist).toHaveBeenCalledWith(a.id, session, receipt)
})

it('retries local persistence with the original receipt', async () => {
  const { provisioning, persist, provider, confirm } = fixture()
  persist.mockRejectedValueOnce(new Error('private diagnostic'))
  const a = await provisioning.start(session)
  confirm(receipt)
  await vi.waitFor(() => expect(provisioning.status(a.id)).toMatchObject({ state: 'failed', retryable: true }))
  expect(JSON.stringify(provisioning.status(a.id))).not.toContain('private')
  expect(await provisioning.start(session)).toEqual(a)
  await vi.waitFor(() => expect(provisioning.status(a.id)).toMatchObject({ state: 'bound' }))
  expect(persist.mock.calls).toEqual([[a.id, session, receipt], [a.id, session, receipt]])
  expect(provider.begin).toHaveBeenCalledTimes(1)
})

it('expires a ticket without binding even if a receipt arrives afterwards', async () => {
  vi.useFakeTimers()
  const { provisioning, persist, confirm } = fixture(1_000)
  const a = await provisioning.start(session)
  await vi.advanceTimersByTimeAsync(1_000)
  confirm(receipt)
  await Promise.resolve()
  expect(provisioning.status(a.id)).toMatchObject({ state: 'expired' })
  expect(persist).not.toHaveBeenCalled()
})

it('ignores confirmation after cancellation', async () => {
  const { provisioning, persist, confirm } = fixture()
  const a = await provisioning.start(session)
  provisioning.cancel(a.id)
  confirm(receipt)
  await Promise.resolve()
  expect(provisioning.status(a.id)).toMatchObject({ state: 'cancelled' })
  expect(persist).not.toHaveBeenCalled()
})

it('keeps the last poll diagnostic available after a failed attempt', async () => {
  const { provider, persist } = fixture()
  const provisioning = createProvisioning({
    begin: provider.begin,
    async waitForRobot(_ticket, _signal, report) {
      report?.({ state: 'waiting' })
      report?.({ state: 'platform_error', code: 123 })
      throw new Error('private receipt')
    },
  }, persist)
  const { id } = await provisioning.start(session)
  await vi.waitFor(() => expect(provisioning.status(id)).toMatchObject({
    state: 'failed', diagnostic: { state: 'platform_error', code: 123 },
  }))
  expect(JSON.stringify(provisioning.status(id))).not.toContain('private receipt')
})
