export type ChatRef = { robotId: string; chatId: string }
export type SessionRef = { agent: 'codex'; sessionId: string; cwd: string }
export type SessionSummary = SessionRef & { title: string }
export type ReplyTarget = { type: 'direct' | 'group'; id: string; robotCode?: string }

export type InboundMessage = {
  chat: ChatRef
  chatName: string
  senderId: string
  senderName: string
  messageId: string
  text: string
  replyTarget: ReplyTarget
}

export type Binding = {
  chat: ChatRef
  session: SessionRef
  allowedSenderIds: string[]
  revision: string
}

export type BindInput = {
  chat: ChatRef
  session: Pick<SessionRef, 'agent' | 'sessionId'>
  allowedSenderIds: string[]
}

export type TurnResult =
  | { kind: 'completed'; text: string }
  | { kind: 'approval_required' | 'session_unavailable' | 'interrupted' | 'failed' }

export interface ChannelAdapter {
  connect(onMessage: (message: InboundMessage) => Promise<void>): Promise<void>
  disconnect(): Promise<void>
  sendText(target: ReplyTarget, text: string): Promise<void>
}

export interface AgentAdapter {
  listSessions(): Promise<SessionSummary[]>
  continueSession(session: SessionRef, text: string, signal: AbortSignal): Promise<TurnResult>
}
