import { setTimeout as delay } from 'node:timers/promises'
import { DWClient, TOPIC_ROBOT, type DWClientDownStream } from 'dingtalk-stream'
import type { ChannelAdapter, InboundMessage, ReplyTarget } from '../../core/contracts.js'
import { parseRobotText } from './event.js'

export type DingTalkConfig = { robotId: string; appKey: string; appSecret: string }
export interface StreamClient {
  connected: boolean
  registerCallbackListener(topic: string, callback: (event: DWClientDownStream) => void): unknown
  socketCallBackResponse(id: string, data: object): void
  connect(): Promise<void>
  disconnect(): void
}

function clientFor(config: DingTalkConfig): StreamClient {
  const client = new DWClient({ clientId: config.appKey, clientSecret: config.appSecret, keepAlive: false })
  // SDK reconnect timers cannot be cancelled once scheduled.
  client.config.autoReconnect = false
  return client
}

export function createDingTalkChannel(
  config: DingTalkConfig,
  { makeClient = clientFor, fetcher = fetch }: {
    makeClient?: (config: DingTalkConfig) => StreamClient
    fetcher?: typeof fetch
  } = {},
): ChannelAdapter & { readonly connected: boolean } {
  let client: StreamClient | undefined
  let stop: AbortController | undefined
  let reconnect: NodeJS.Timeout | undefined
  let connecting: Promise<void> | undefined
  let token: { value: string; expiresAt: number } | undefined

  async function open(onMessage: (message: InboundMessage) => Promise<void>, signal: AbortSignal) {
    const stream = makeClient(config)
    client = stream
    stream.registerCallbackListener(TOPIC_ROBOT, event => {
      if (signal.aborted || client !== stream) return
      const message = parseRobotText(config.robotId, event.data)
      void Promise.resolve().then(async () => {
        if (signal.aborted || client !== stream) return
        if (message) await onMessage(message)
        if (!signal.aborted && client === stream) stream.socketCallBackResponse(event.headers.messageId, { success: true })
      }).catch(() => { console.error('钉钉事件暂未确认，等待平台重投') })
    })
    try {
      await stream.connect()
      for (let attempt = 0; !stream.connected && attempt < 50; attempt++) await delay(100, undefined, { signal })
      if (signal.aborted || !stream.connected) throw new Error()
    } catch {
      stream.disconnect()
      if (client === stream) client = undefined
      throw new Error('钉钉连接失败，请检查应用凭证、Stream 设置与网络')
    }
  }

  async function post(path: string, data: object, authorization?: string) {
    try {
      const response = await fetcher('https://api.dingtalk.com' + path, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', ...(authorization ? { 'x-acs-dingtalk-access-token': authorization } : {}) },
        body: JSON.stringify(data),
      })
      if (response.ok) return await response.json() as Record<string, unknown>
    } catch {
      // The provider response can contain credentials or user content.
    }
    throw new Error('钉钉 API 请求失败')
  }

  async function accessToken() {
    if (token && token.expiresAt > Date.now()) return token.value
    const result = await post('/v1.0/oauth2/accessToken', { appKey: config.appKey, appSecret: config.appSecret })
    if (typeof result.accessToken !== 'string' || !result.accessToken) throw new Error('钉钉访问令牌不可用')
    token = { value: result.accessToken, expiresAt: Date.now() + (Number(result.expireIn) - 60) * 1000 }
    return token.value
  }

  async function sendChunk(target: ReplyTarget, content: string) {
    const group = target.type === 'group'
    const result = await post(group ? '/v1.0/robot/groupMessages/send' : '/v1.0/robot/oToMessages/batchSend', {
      robotCode: target.robotCode ?? config.appKey,
      ...(group ? { openConversationId: target.id } : { userIds: [target.id] }),
      msgKey: 'sampleText',
      msgParam: JSON.stringify({ content }),
    }, await accessToken())
    if (!result.processQueryKey || result.success === false
      || (Array.isArray(result.invalidStaffIdList) && result.invalidStaffIdList.length)
      || (Array.isArray(result.flowControlledStaffIdList) && result.flowControlledStaffIdList.length)) {
      throw new Error('钉钉未确认消息提交')
    }
  }

  return {
    get connected() { return Boolean(client?.connected && !stop?.signal.aborted) },
    async connect(onMessage) {
      if (stop) return
      const controller = new AbortController()
      stop = controller
      const { signal } = controller
      try {
        await open(onMessage, signal)
      } catch (error) {
        if (stop === controller) stop = undefined
        throw error
      }
      if (signal.aborted) return
      reconnect = setInterval(() => {
        if (signal.aborted || client?.connected || connecting) return
        client?.disconnect()
        connecting = open(onMessage, signal).catch(() => {}).finally(() => { connecting = undefined })
      }, 5_000)
      reconnect.unref()
    },
    async disconnect() {
      stop?.abort()
      stop = undefined
      clearInterval(reconnect)
      const stream = client
      client = undefined
      stream?.disconnect()
    },
    async sendText(target, text) {
      let chunk = ''
      let bytes = 0
      for (const character of text) {
        const length = Buffer.byteLength(character)
        if (bytes + length > 3000) {
          await sendChunk(target, chunk)
          chunk = ''
          bytes = 0
        }
        chunk += character
        bytes += length
      }
      if (chunk) await sendChunk(target, chunk)
    },
  }
}
