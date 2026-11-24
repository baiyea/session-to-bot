import { describe, expect, it, vi } from 'vitest'
import { createDingTalkChannel, type StreamClient } from './channel.js'
import type { DWClientDownStream } from 'dingtalk-stream'

const config = { robotId: 'robot-id', appKey: 'your-app', appSecret: 'private-secret' }
function streamFixture() {
  const calls: string[] = []
  let callback: (event: DWClientDownStream) => void = () => {}
  const client: StreamClient = {
    connected: true,
    registerCallbackListener(_topic, listener) { callback = listener },
    socketCallBackResponse() { calls.push('ack') },
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(),
  }
  const fire = (data: object) => callback({ headers: { messageId: 'delivery-id' }, data: JSON.stringify(data) } as DWClientDownStream)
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

  it('redacts_secrets_on_connection_error', async () => {
    const { client } = streamFixture()
    client.connect = async () => { throw new Error(config.appSecret) }
    const channel = createDingTalkChannel(config, { makeClient: () => client })
    await expect(channel.connect(async () => {})).rejects.toThrow('钉钉连接失败')
    await expect(channel.connect(async () => {})).rejects.not.toThrow(config.appSecret)
  })
})
