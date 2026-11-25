import { describe, expect, it, vi } from 'vitest'
import { createDingTalkChannel, type StreamClient } from './channel.js'
import type { StreamEvent } from './stream.js'

const config = { robotId: 'robot-id', appKey: 'your-app', appSecret: 'private-secret' }
function streamFixture() {
  const calls: string[] = []
  let callback: (event: StreamEvent) => void = () => {}
  const client: StreamClient = {
    connected: true,
    onMessage(listener) { callback = listener },
    acknowledge() { calls.push('ack') },
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(),
  }
  const fire = (data: object) => callback({ headers: { messageId: 'delivery-id' }, data: JSON.stringify(data) } as StreamEvent)
  return { client, calls, fire }
}

const inbound = {
  conversationId: 'conversation', conversationType: '1', senderStaffId: 'user',
  msgId: 'msg-id', msgtype: 'text', text: { content: ' hello ' }, sessionWebhookExpiredTime: 0,
}

describe('DingTalk channel', () => {
  it('acknowledges_after_durable_accept and drops late callbacks once stopped', async () => {
    const { client, calls, fire } = streamFixture()
    const channel = createDingTalkChannel(config, { makeClient: () => client })
    const accept = vi.fn(async () => { calls.push('accept') })
    await channel.connect(accept)
    fire(inbound)
    await vi.waitFor(() => expect(calls).toEqual(['accept', 'ack']))
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({
      chat: { robotId: config.robotId, chatId: inbound.conversationId },
      replyTarget: { type: 'direct', id: 'user' },
      text: 'hello',
    }))
    await channel.disconnect()
    fire(inbound)
    expect(accept).toHaveBeenCalledTimes(1)
    expect(client.disconnect).toHaveBeenCalledOnce()
  })

  it('keeps rejected events unacknowledged for redelivery', async () => {
    const { client, calls, fire } = streamFixture()
    const channel = createDingTalkChannel(config, { makeClient: () => client })
    const accept = vi.fn(async () => { throw new Error('database error') })
    await channel.connect(accept)
    fire(inbound)
    await vi.waitFor(() => expect(accept).toHaveBeenCalledOnce())
    expect(calls).toEqual([])
    await channel.disconnect()
  })

  it('sends_to_original_direct_or_group_target using stable IDs', async () => {
    const calls: Array<{ url: string; body: any }> = []
    const fetcher = async (url: URL | RequestInfo, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
      if (String(url).endsWith('/accessToken')) return Response.json({ accessToken: 'token', expireIn: 7200 })
      return Response.json({ processQueryKey: 'sent' })
    }
    const channel = createDingTalkChannel(config, { fetcher })
    await channel.sendText({ type: 'direct', id: 'user' }, 'answer')
    await channel.sendText({ type: 'group', id: 'group' }, 'answer')
    expect(calls[1]).toMatchObject({ url: expect.stringMatching(/oToMessages\/batchSend$/), body: { userIds: ['user'] } })
    expect(calls[2]).toMatchObject({ url: expect.stringMatching(/groupMessages\/send$/), body: { openConversationId: 'group' } })
  })


  it('stops delivery when a binding changes during token acquisition', async () => {
    let current = true
    const fetcher = vi.fn(async () => {
      current = false
      return Response.json({ accessToken: 'token', expireIn: 7200 })
    })
    const channel = createDingTalkChannel(config, { fetcher })
    const onSent = vi.fn()
    await channel.sendText({ type: 'group', id: 'group' }, 'private reply', () => current, onSent)
    expect(fetcher).toHaveBeenCalledOnce()
    expect(onSent).not.toHaveBeenCalled()
  })

  it('reports only the portions accepted by DingTalk', async () => {
    const first = '中'.repeat(1000)
    let sends = 0
    const fetcher = async (url: URL | RequestInfo) => {
      if (String(url).endsWith('/accessToken')) return Response.json({ accessToken: 'token', expireIn: 7200 })
      return Response.json(++sends === 1 ? { processQueryKey: 'sent' } : { success: false })
    }
    const channel = createDingTalkChannel(config, { fetcher })
    const onSent = vi.fn()
    await expect(channel.sendText({ type: 'group', id: 'group' }, first + 'failed', undefined, onSent)).rejects.toThrow()
    expect(onSent.mock.calls).toEqual([[0, first, expect.any(Number)]])
  })

  it('redacts_secrets_on_connection_error', async () => {
    const { client } = streamFixture()
    client.connect = async () => { throw new Error(config.appSecret) }
    const channel = createDingTalkChannel(config, { makeClient: () => client })
    await expect(channel.connect(async () => {})).rejects.toThrow('钉钉连接失败')
    await expect(channel.connect(async () => {})).rejects.not.toThrow(config.appSecret)
  })
})
