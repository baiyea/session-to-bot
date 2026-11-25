import type { AgentAdapter, InboundMessage, MessageSent, ReplyTarget, TurnResult } from './contracts.js'
import type { BridgeStore } from './store.js'

type BridgeOptions = {
  store: BridgeStore
  agent: AgentAdapter
  canDeliver?(robotId: string): boolean
  sendText(robotId: string, target: ReplyTarget, text: string, isCurrent: () => boolean, onSent: MessageSent): Promise<void>
}

const failureText = {
  approval_required: 'Codex 需要本机审批，此轮已中止。请在电脑上处理后重试。',
  session_in_use: '目标 Codex 会话正在被另一个 Codex 进程占用。请在占用端释放该会话后重新发送。',
  session_unavailable: '目标 Codex 会话当前无法续接。请确认会话空闲，或在管理后台重新绑定。',
  interrupted: '本轮已中断。',
  failed: 'Codex 处理失败。请在电脑上查看桥接状态后重试。',
}

export function createBridge({ store, agent, sendText, canDeliver = () => true }: BridgeOptions) {
  const workers = new Map<string, Promise<void>>()
  let active: AbortController | undefined

  async function drain(sessionId: string, signal: AbortSignal) {
    while (!signal.aborted) {
      const job = store.pendingFor(sessionId)
      if (!job) return
      const { id, binding, message } = job
      const isCurrent = () => store.isCurrentBinding(binding)
      if (!isCurrent()) {
        store.finish(id, 'binding_changed')
        continue
      }
      if (!canDeliver(message.chat.robotId)) return
      store.claim(id)
      const result: TurnResult = await agent.continueSession(binding.session, message.text, signal)
        .catch(() => ({ kind: 'failed' }))
      if (!isCurrent()) {
        store.finish(id, 'binding_changed')
        continue
      }
      const mayReply = () => isCurrent() && (!signal.aborted || result.kind === 'interrupted')
      let archiveFailed = false
      try {
        if (mayReply()) {
          await sendText(message.chat.robotId, message.replyTarget,
            result.kind === 'completed' ? result.text : failureText[result.kind], mayReply, (part, text, occurredAt) => {
              try {
                store.recordSent(id, part, text, occurredAt)
              } catch (error) {
                archiveFailed = true
                throw error
              }
            })
        }
        store.finish(id, !isCurrent() ? 'binding_changed' : signal.aborted ? 'interrupted' : result.kind)
      } catch {
        store.finish(id, archiveFailed ? 'uncertain' : 'reply_failed')
      }
    }
  }

  function wake() {
    if (!active) return
    const { signal } = active
    for (const sessionId of store.pendingSessions()) {
      if (workers.has(sessionId)) continue
      const next = store.pendingFor(sessionId)
      if (!next || (!canDeliver(next.message.chat.robotId)
        && store.isCurrentBinding(next.binding))) continue
      const work = Promise.resolve().then(() => drain(sessionId, signal)).finally(() => workers.delete(sessionId))
      workers.set(sessionId, work)
      // A storage failure is visible as an interrupted delivery on recovery.
      void work.then(wake).catch(() => { console.error('消息队列存储失败') })
    }
  }

  return {
    async accept(message: InboundMessage) {
      store.accept(message)
      wake()
    },
    start() {
      active ??= new AbortController()
      wake()
    },
    async stop() {
      active?.abort()
      active = undefined
      await Promise.allSettled(workers.values())
    },
    wake,
    isBusy(sessionId: string) { return workers.has(sessionId) },
    async idle() { while (workers.size) await Promise.all(workers.values()) },
  }
}
