import type { DesktopQueueAdapter, QueueObservation, QueueRef, QueueSubmission, SessionRef } from '../../core/contracts.js'
import { CodexRpcResponseError, openAppServer, type Rpc } from './app-server.js'
import { desktopQueueProfile } from './desktop-readiness.js'

type Item = { type: string; clientId?: string; phase?: string; text?: string }
type Turn = { id: string; status: string; items: Item[] }
type QueueItem = { id: string; clientUserMessageId: string }
type Page<T> = { data: T[]; nextCursor: string | null }

export function createDesktopQueue(executable: string, checkOwner: DesktopQueueAdapter['check'], createRpc = openAppServer): DesktopQueueAdapter {
  async function useRpc<T>(signal: AbortSignal, run: (rpc: Rpc) => Promise<T>) {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
    bounded.throwIfAborted()
    const rpc = createRpc(executable)
    const close = () => rpc.close()
    bounded.addEventListener('abort', close, { once: true })
    try {
      await rpc.request('initialize', {
        clientInfo: { name: 'session_to_bot', title: 'Session to Bot', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      })
      rpc.notify('initialized')
      return await run(rpc)
    } finally {
      bounded.removeEventListener('abort', close)
      if (!bounded.aborted) close()
    }
  }

  async function find<T>(rpc: Rpc, method: string, params: Record<string, unknown>, matches: (row: T) => boolean) {
    let cursor: string | null = null
    const cursors = new Set<string>()
    do {
      const page = await rpc.request(method, { ...params, cursor, limit: 50 }) as Page<T>
      const matching = page.data.filter(matches)
      if (matching.length > 1) throw new Error('Ambiguous Codex message identity')
      if (matching.length === 1) return matching[0]
      cursor = page.nextCursor
      if (cursor) {
        if (cursors.has(cursor) || cursors.size >= 39) throw new Error('Incomplete Codex pagination')
        cursors.add(cursor)
      }
    } while (cursor)
  }

  const queued = (rpc: Rpc, ref: QueueRef) => find<QueueItem>(rpc, 'thread/queue/list', { threadId: ref.session.sessionId },
    row => row.clientUserMessageId === ref.clientUserMessageId)

  async function checkRuntime(rpc: Rpc, session: SessionRef) {
    const { requirements } = await rpc.request('configRequirements/read', {}) as { requirements?: {
      allowedPermissionProfiles?: Record<string, boolean>; defaultPermissions?: string; allowedApprovalPolicies?: string[];
      allowedWebSearchModes?: string[]; allowManagedHooksOnly?: boolean; allowBrowserAndComputerUse?: boolean;
      allowRemoteControl?: boolean; featureRequirements?: Record<string, boolean>;
    } }
    if (!requirements || requirements.defaultPermissions !== desktopQueueProfile ||
      Object.keys(requirements.allowedPermissionProfiles ?? {}).length !== 1 ||
      requirements.allowedPermissionProfiles?.[desktopQueueProfile] !== true ||
      requirements.allowedApprovalPolicies?.join(',') !== 'never' || requirements.allowedWebSearchModes?.join(',') !== 'disabled' ||
      requirements.allowManagedHooksOnly !== true || requirements.allowBrowserAndComputerUse !== false ||
      requirements.allowRemoteControl !== false || requirements.featureRequirements?.plugins !== false ||
      requirements.featureRequirements?.memories !== false) return 'policy_unverified'
    const { thread } = await rpc.request('thread/read', { threadId: session.sessionId, includeTurns: false }) as {
      thread: { id: string; cwd: string; archived?: boolean }
    }
    if (thread.id !== session.sessionId || thread.cwd !== session.cwd || thread.archived) return 'not_loaded'
    return 'ready'
  }

  return {
    async check(session, signal, turnId) {
      const owner = await checkOwner(session, signal, turnId)
      if (owner !== 'ready') return owner
      return useRpc(signal, rpc => checkRuntime(rpc, session)).catch(() => 'policy_unverified')
    },
    async submit(ref, text, maySubmit, signal): Promise<QueueSubmission> {
      try {
        return await useRpc(signal, async rpc => {
          if (signal.aborted || !maySubmit()) return { kind: 'blocked', readiness: 'revoked' }
          const runtime = await checkRuntime(rpc, ref.session)
          if (runtime !== 'ready') return { kind: 'blocked', readiness: runtime }
          const owner = await checkOwner(ref.session, signal)
          if (owner !== 'ready') return { kind: 'blocked', readiness: owner }
          if (signal.aborted || !maySubmit()) return { kind: 'blocked', readiness: 'revoked' }
          const response = await rpc.request('thread/queue/add', {
            threadId: ref.session.sessionId, clientUserMessageId: ref.clientUserMessageId,
            input: [{ type: 'text', text, text_elements: [] }],
          }) as { queuedSubmission?: QueueItem }
          const item = response.queuedSubmission
          return item?.clientUserMessageId === ref.clientUserMessageId && item.id
            ? { kind: 'accepted', queueItemId: item.id } : { kind: 'uncertain' }
        })
      } catch (error) {
        return { kind: error instanceof CodexRpcResponseError && error.code === -32601 ? 'rejected' : 'uncertain' }
      }
    },
    async observe(ref, signal): Promise<QueueObservation> {
      return useRpc(signal, async rpc => {
        const turn = await find<Turn>(rpc, 'thread/turns/list', { threadId: ref.session.sessionId, itemsView: 'full' },
          row => row.items.some(item => item.type === 'userMessage' && item.clientId === ref.clientUserMessageId))
        if (turn) {
          if (turn.items.filter(item => item.type === 'userMessage').length !== 1) return { kind: 'unresolved' } as const
          if (turn.status === 'inProgress' || turn.status === 'interrupted') return { kind: 'running', turnId: turn.id } as const
          if (turn.status === 'failed') return { kind: 'failed', turnId: turn.id } as const
          const answers = turn.items.filter(item => item.type === 'agentMessage' && item.phase === 'final_answer' && item.text?.trim())
          if (turn.status === 'completed' && answers.length === 1) {
            return { kind: 'completed', turnId: turn.id, text: answers[0].text! } as const
          }
          return { kind: 'unresolved' } as const
        }
        const pending = await queued(rpc, ref)
        return pending?.id && (!ref.queueItemId || ref.queueItemId === pending.id)
          ? { kind: 'queued', queueItemId: pending.id } as const : { kind: 'unresolved' } as const
      }).catch(() => ({ kind: 'unresolved' }))
    },
    async withdraw(ref, signal) {
      return useRpc(signal, async rpc => {
        const item = await queued(rpc, ref)
        if (!item?.id || (ref.queueItemId && item.id !== ref.queueItemId)) return 'unconfirmed'
        const result = await rpc.request('thread/queue/delete', { threadId: ref.session.sessionId, queuedSubmissionId: item.id }) as { deleted?: boolean }
        return result.deleted === true ? 'withdrawn' : 'unconfirmed'
      }).catch(() => 'unconfirmed')
    },
  }
}
