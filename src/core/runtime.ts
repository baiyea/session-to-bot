import { createHash, randomUUID } from 'node:crypto'
import { createDingTalkChannel, type DingTalkConfig } from '../channels/dingtalk/channel.js'
import { createBridge } from './bridge.js'
import type { AgentAdapter, BindInput, BridgeState, BridgeStatus } from './contracts.js'
import { errorResponse, type ControlHandler, type ControlResponse, type RobotInput } from './control-protocol.js'
import type { CredentialStore } from './credentials.js'
import type { BridgeStore, Robot } from './store.js'

type RuntimeOptions = {
  store: BridgeStore
  credentials: CredentialStore
  agent: AgentAdapter
  openWeb(): Promise<URL>
  channel?: typeof createDingTalkChannel
}

const okay = (data?: unknown): ControlResponse => ({ ok: true, data })

export function createRuntime({ store, credentials, agent, openWeb, channel = createDingTalkChannel }: RuntimeOptions) {
  const channels = new Map<string, ReturnType<typeof createDingTalkChannel>>()
  const failures = new Set<string>()
  let state: BridgeState = 'stopped'
  let changing = Promise.resolve()
  const bridge = createBridge({
    agent, store,
    canDeliver: robotId => channels.get(robotId)?.connected === true,
    async sendText(robotId, to, text, isCurrent) {
      const adapter = channels.get(robotId)
      if (!adapter) throw new Error('机器人未连接')
      await adapter.sendText(to, text, isCurrent)
    },
  })

  function serialize(action: () => Promise<ControlResponse>) {
    const result = changing.then(action)
    changing = result.then(() => {}, () => {})
    return result
  }

  function status(): BridgeStatus {
    const robots = store.listRobots().map(robot => ({
      ...robot,
      status: (failures.has(robot.id) ? 'error' : channels.get(robot.id)?.connected ? 'connected'
        : state === 'stopped' ? 'stopped' : 'disconnected') as BridgeStatus['robots'][number]['status'],
    }))
    return {
      state: state === 'running' && !robots.some(robot => robot.status === 'connected') ? 'error' : state,
      pid: process.pid, robots, lastDelivery: store.lastDelivery(),
    }
  }

  async function connectRobot(robot: Robot) {
    try {
      const secret = await credentials.get(robot.id)
      if (!secret) throw new Error('凭证不可用')
      const adapter = channel({ ...secret, robotId: robot.id }, { onConnected: bridge.wake })
      channels.set(robot.id, adapter)
      await adapter.connect(bridge.accept)
      failures.delete(robot.id)
    } catch {
      channels.delete(robot.id)
      failures.add(robot.id)
    }
  }

  async function testRobot(robot: RobotInput) {
    if (robot.id && channels.get(robot.id)?.connected) {
      const saved = await credentials.get(robot.id)
      if (saved?.appKey === robot.appKey && saved.appSecret === robot.appSecret) return okay()
    }
    const config: DingTalkConfig = { robotId: robot.id ?? randomUUID(), appKey: robot.appKey, appSecret: robot.appSecret }
    const adapter = channel(config)
    try {
      await adapter.connect(async () => { throw new Error('当前仅测试连接') })
      return okay()
    } catch {
      return errorResponse('dingtalk_connect', '钉钉连接失败，请核对应用凭证和 Stream 设置')
    } finally {
      await adapter.disconnect()
    }
  }

  async function saveRobot(input: RobotInput) {
    const current = input.id && store.listRobots().find(robot => robot.id === input.id)
    if (input.id && !current) return errorResponse('not_found', '机器人已不存在')
    const id = current ? current.id : randomUUID()
    const account = createHash('sha256').update(input.appKey).digest('hex')
    if (current && store.robotAccount(id) !== account) {
      return errorResponse('robot_identity_changed', '更换钉钉应用请添加新的机器人，已有绑定会保留在原机器人')
    }
    const previous = current ? await credentials.get(id) : null
    await credentials.set(id, { appKey: input.appKey, appSecret: input.appSecret })
    const robot = { id, name: input.name }
    try {
      if (current) store.updateRobot(robot, account)
      else store.addRobot(robot, account)
    } catch (error) {
      if (previous) await credentials.set(id, previous)
      else await credentials.delete(id)
      if ((error as { errcode?: number }).errcode === 2067) return errorResponse('duplicate_robot', '此钉钉应用已经添加')
      throw error
    }
    if (state === 'running') {
      await channels.get(id)?.disconnect()
      await connectRobot(robot)
      bridge.start()
    }
    return okay(robot)
  }

  async function bind(input: BindInput) {
    const chat = store.listChats().find(row => row.robotId === input.chat.robotId && row.chatId === input.chat.chatId)
    if (!chat) return errorResponse('not_found', '请先向机器人发一条消息，再选择该聊天')
    const memberIds = chat.senders.map(sender => sender.id)
    const senders = chat.type === 'direct' ? memberIds : [...new Set(input.allowedSenderIds)]
    if (!senders.length || senders.some(id => !memberIds.includes(id))) {
      return errorResponse('invalid_sender', '请选择已出现在此聊天中的授权成员')
    }
    const session = (await agent.listSessions()).find(row => row.sessionId === input.session.sessionId && row.agent === input.session.agent)
    if (!session) return errorResponse('not_found', '会话当前无法续接，请刷新列表后选择空闲会话')
    return okay(store.bind(input.chat, { agent: session.agent, sessionId: session.sessionId, cwd: session.cwd }, senders))
  }

  async function stop() {
    state = 'stopping'
    await bridge.stop()
    await Promise.allSettled([...channels.values()].map(adapter => adapter.disconnect()))
    channels.clear()
    failures.clear()
    state = 'stopped'
    return okay(status())
  }

  const handle: ControlHandler = async request => {
    switch (request.command) {
      case 'status': return okay(status())
      case 'listRobots': return okay(status().robots)
      case 'listChats': return okay(store.listChats())
      case 'listBindings': return okay(store.listBindings())
      case 'listSessions':
        return agent.listSessions().then(okay, () => errorResponse('codex_unavailable', '无法列出 Codex 会话，请确认本机已安装并登录 Codex'))
      case 'bind': return bind(request.binding)
      case 'unbind': store.unbind(request.chat); return okay()
      case 'testRobot': return serialize(() => testRobot(request.robot))
      case 'saveRobot': return serialize(() => saveRobot(request.robot))
      case 'start': return serialize(async () => {
        const robots = store.listRobots()
        if (!robots.length) return errorResponse('not_configured', '请先在管理后台添加钉钉机器人')
        state = 'starting'
        for (const robot of robots) if (!channels.has(robot.id)) await connectRobot(robot)
        state = 'running'
        bridge.start()
        return okay(status())
      })
      case 'stop':
      case 'shutdown': return serialize(stop)
      case 'openWeb': {
        try { return okay({ url: (await openWeb()).href }) } catch {
          return errorResponse('web_unavailable', '管理后台启动失败，请检查安装包与本机端口')
        }
      }
    }
  }
  return { handle, stop: () => serialize(stop) }
}
