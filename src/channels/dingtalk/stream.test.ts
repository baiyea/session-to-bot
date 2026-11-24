import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRobotStream, robotTopic } from './stream.js'

afterEach(() => vi.unstubAllGlobals())

describe('DingTalk Stream transport', () => {
  it('bounds its gateway request and subscribes only to the robot topic', async () => {
    const controller = new AbortController()
    const fetcher = vi.fn(async (_url: string, request: RequestInit) => {
      expect(JSON.parse(String(request.body)).subscriptions).toEqual([{ type: 'CALLBACK', topic: robotTopic }])
      expect(request.signal).toBe(controller.signal)
      throw new Error('blocked network')
    })
    vi.stubGlobal('fetch', fetcher)
    const stream = createRobotStream({ robotId: 'bot', appKey: 'key', appSecret: 'secret' })
    await expect(stream.connect(controller.signal)).rejects.toThrow('blocked network')
    expect(fetcher).toHaveBeenCalledOnce()
  })
})
