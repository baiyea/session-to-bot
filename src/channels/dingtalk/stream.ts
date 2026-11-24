import type { DingTalkConfig } from './channel.js'

export const robotTopic = '/v1.0/im/bot/messages/get'
export type StreamEvent = { headers: { messageId: string }; data: string }

export interface StreamClient {
  readonly connected: boolean
  onMessage(callback: (event: StreamEvent) => void): void
  acknowledge(id: string): void
  connect(signal: AbortSignal): Promise<void>
  disconnect(): void
}

export function createRobotStream(config: DingTalkConfig): StreamClient {
  let socket: WebSocket | undefined
  let receive: (event: StreamEvent) => void = () => {}

  function send(data: object) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data))
  }

  return {
    get connected() { return socket?.readyState === WebSocket.OPEN },
    onMessage(callback) { receive = callback },
    acknowledge(messageId) {
      send({
        code: 200, message: 'OK',
        headers: { contentType: 'application/json', messageId },
        data: JSON.stringify({ response: { success: true } }),
      })
    },
    async connect(signal) {
      const response = await fetch('https://api.dingtalk.com/v1.0/gateway/connections/open', {
        method: 'POST', redirect: 'error', signal,
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId: config.appKey, clientSecret: config.appSecret,
          ua: 'session-to-bot/0.1',
          subscriptions: [{ type: 'CALLBACK', topic: robotTopic }],
        }),
      })
      if (!response.ok) throw new Error('钉钉 Stream 网关拒绝连接')
      const { endpoint, ticket } = await response.json()
      if (typeof endpoint !== 'string' || typeof ticket !== 'string' || !ticket) throw new Error('钉钉 Stream 网关响应无效')
      const url = new URL(endpoint)
      if (url.protocol !== 'wss:' || !url.hostname.endsWith('.dingtalk.com') || url.username || url.password) {
        throw new Error('钉钉 Stream 网关地址无效')
      }
      url.searchParams.set('ticket', ticket)
      signal.throwIfAborted()
      const connection = new WebSocket(url)
      socket = connection
      connection.addEventListener('message', ({ data }) => {
        if (socket !== connection || typeof data !== 'string') return
        let frame
        try { frame = JSON.parse(data) } catch { return }
        if (!frame || !frame.headers || typeof frame.headers.messageId !== 'string') return
        if (frame.type === 'SYSTEM' && frame.headers.topic === 'ping') {
          send({ code: 200, message: 'OK', headers: frame.headers, data: frame.data })
        } else if (frame.type === 'SYSTEM' && frame.headers.topic === 'disconnect') {
          connection.close()
        } else if (frame.type === 'CALLBACK' && frame.headers.topic === robotTopic && typeof frame.data === 'string') {
          receive({ headers: { messageId: frame.headers.messageId }, data: frame.data })
        }
      })
      await new Promise<void>((resolve, reject) => {
        const failed = () => { clear(); reject(new Error('钉钉 Stream 连接未建立')) }
        const opened = () => { clear(); resolve() }
        const aborted = () => { connection.close(); failed() }
        function clear() {
          signal.removeEventListener('abort', aborted)
          connection.removeEventListener('open', opened)
          connection.removeEventListener('error', failed)
          connection.removeEventListener('close', failed)
        }
        connection.addEventListener('open', opened)
        connection.addEventListener('error', failed)
        connection.addEventListener('close', failed)
        signal.addEventListener('abort', aborted, { once: true })
        if (signal.aborted) aborted()
      })
    },
    disconnect() {
      const connection = socket
      socket = undefined
      connection?.close()
    },
  }
}
