import { afterEach, expect, it, vi } from 'vitest'
import { createDingTalkProvisioner } from './provisioning.js'

const verification = 'https://open-dev.dingtalk.com/openapp/registration/openClaw?code=fixture'

afterEach(() => vi.useRealTimers())

it('polls the same device until DingTalk confirms creation and only returns credential fields', async () => {
  vi.useFakeTimers()
  const requests: Array<[string, unknown]> = []
  let polls = 0
  const fetcher = async (url: URL | RequestInfo, init?: RequestInit) => {
    const action = new URL(String(url)).pathname.split('/').pop()!
    requests.push([action, JSON.parse(String(init?.body))])
    if (action === 'init') return Response.json({ errcode: 0, nonce: 'nonce' })
    if (action === 'begin') return Response.json({
      errcode: 0, device_code: 'device', verification_uri_complete: verification, expires_in: 120, interval: 2,
    })
    return Response.json(++polls === 1 ? { errcode: 0, status: 'WAITING' } : {
      errcode: 0, status: 'SUCCESS', client_id: 'app', client_secret: 'secret', userId: 'unverified',
    })
  }
  const provider = createDingTalkProvisioner(fetcher)
  const signal = new AbortController().signal
  const ticket = await provider.begin(signal)
  expect(ticket.verificationUrl).toBe(verification)
  const result = provider.waitForRobot(ticket, signal)
  await vi.advanceTimersByTimeAsync(4_000)
  await expect(result).resolves.toEqual({ appKey: 'app', appSecret: 'secret' })
  expect(requests).toEqual([
    ['init', { source: 'DING_DWS_CLAW' }], ['begin', { nonce: 'nonce' }],
    ['poll', { device_code: 'device' }], ['poll', { device_code: 'device' }],
  ])
})

it('rejects a QR redirect to an unrecognized origin', async () => {
  const provider = createDingTalkProvisioner(async url => Response.json(String(url).endsWith('/init') ?
    { errcode: 0, nonce: 'nonce' } : {
      errcode: 0, device_code: 'device', verification_uri_complete: 'https://example.com/scan', expires_in: 120, interval: 2,
    }))
  await expect(provider.begin(new AbortController().signal)).rejects.toThrow('扫码地址')
})

it('keeps retrying the same ticket after intermittent transport failures', async () => {
  let attempts = 0
  const provider = createDingTalkProvisioner(async () => {
    if (++attempts <= 3) throw new Error('connection reset')
    return Response.json({ errcode: 0, status: 'SUCCESS', client_id: 'app', client_secret: 'secret' })
  })
  await expect(provider.waitForRobot({
    verificationUrl: verification, deviceCode: 'same-device', expiresAt: Date.now() + 1_000, intervalMs: 1,
  }, new AbortController().signal)).resolves.toEqual({ appKey: 'app', appSecret: 'secret' })
})

it('reports only the allowlisted status and numeric error code for a rejected poll', async () => {
  const provider = createDingTalkProvisioner(async () => Response.json({
    errcode: 123, status: 'private-device-code', errmsg: 'private receipt', client_secret: 'private secret',
  }))
  const report = vi.fn()
  await expect(provider.waitForRobot({
    verificationUrl: verification, deviceCode: 'same-device', expiresAt: Date.now() + 1_000, intervalMs: 1,
  }, new AbortController().signal, report)).rejects.toThrow('钉钉注册服务拒绝请求')
  expect(report.mock.calls).toEqual([[{ state: 'platform_error', code: 123 }]])
})

it('keeps the ticket after an unknown intermediate status and accepts the normalized success receipt', async () => {
  const replies = [
    { errcode: 0, status: 'WAITING' },
    { errcode: 0, status: 'unrecognized', client_id: 'premature', client_secret: 'premature' },
    { errcode: 0, status: ' success ', client_id: 'app', client_secret: 'secret' },
  ]
  const provider = createDingTalkProvisioner(async () => Response.json(replies.shift()))
  const report = vi.fn()
  await expect(provider.waitForRobot({
    verificationUrl: verification, deviceCode: 'same-device', expiresAt: Date.now() + 1_000, intervalMs: 1,
  }, new AbortController().signal, report)).resolves.toEqual({ appKey: 'app', appSecret: 'secret' })
  expect(report.mock.calls).toEqual([[{ state: 'waiting' }], [{ state: 'unknown' }], [{ state: 'success' }]])
})
