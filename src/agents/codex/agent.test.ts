import { describe, expect, it } from 'vitest'
import { createCodexAgent } from './agent.js'
import type { Rpc } from './app-server.js'

const session = { agent: 'codex' as const, sessionId: 'existing-session', cwd: process.cwd() }

function fixture(mode: 'complete' | 'missing' | 'approval' | 'commentary') {
  const calls: Array<[string, unknown]> = []
  const replies: unknown[] = []
  const handler: { callback?: (message: any) => void } = {}
  const rpc: Rpc = {
    async request(method, params) {
      calls.push([method, params])
      switch (method) {
        case 'thread/list': return { data: [{ id: session.sessionId, name: 'Saved session', cwd: session.cwd }], nextCursor: null }
        case 'thread/resume':
          if (mode === 'missing') throw new Error('thread not found')
          return { thread: { id: session.sessionId, cwd: session.cwd, status: { type: 'idle' } } }
        case 'turn/start':
          if (mode === 'approval') handler.callback?.({ method: 'item/commandExecution/requestApproval', id: 77 })
          handler.callback?.({ method: 'item/completed', params: { threadId: session.sessionId, turnId: 'turn', item: { type: 'agentMessage', id: 'msg', text: 'saved context', phase: mode === 'commentary' ? 'commentary' : 'final_answer' } } })
          handler.callback?.({ method: 'turn/completed', params: { threadId: session.sessionId, turn: { id: 'turn', status: 'completed' } } })
          return { turn: { id: 'turn' } }
        default: return {}
      }
    },
    notify() {},
    respond(id, result) { replies.push({ id, result }) },
    reject() {},
    onMessage(callback) { handler.callback = callback },
    onClose() {},
    close() {},
  }
  return { calls, replies, agent: createCodexAgent('codex', () => rpc) }
}

describe('Codex agent', () => {
  it('continues_requested_session and retains text received before the turn response', async () => {
    const { agent, calls } = fixture('complete')
    expect(await agent.listSessions()).toEqual([{ ...session, title: 'Saved session' }])
    expect(await agent.continueSession(session, 'recall it', new AbortController().signal)).toEqual({ kind: 'completed', text: 'saved context' })
    expect(calls.find(([method]) => method === 'thread/resume')?.[1]).toMatchObject({ threadId: 'existing-session' })
    expect(calls.map(([method]) => method)).not.toContain('thread/start')
  })

  it('reports_missing_session without starting a turn', async () => {
    const { agent, calls } = fixture('missing')
    expect(await agent.continueSession(session, 'recall it', new AbortController().signal)).toMatchObject({ kind: 'session_unavailable' })
    expect(calls.map(([method]) => method)).not.toContain('turn/start')
  })

  it('does not treat a commentary item as a final answer', async () => {
    const { agent } = fixture('commentary')
    expect(await agent.continueSession(session, 'recall it', new AbortController().signal)).toEqual({ kind: 'failed' })
  })

  it('declines_local_approval and interrupts the owned turn', async () => {
    const { agent, calls, replies } = fixture('approval')
    expect(await agent.continueSession(session, 'recall it', new AbortController().signal)).toMatchObject({ kind: 'approval_required' })
    expect(replies).toEqual([{ id: 77, result: { decision: 'decline' } }])
    expect(calls.find(([method]) => method === 'turn/interrupt')?.[1]).toEqual({ threadId: session.sessionId, turnId: 'turn' })
  })
})
