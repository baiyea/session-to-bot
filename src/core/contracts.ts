export type ChatRef = { robotId: string; chatId: string }
export type SessionRef = { agent: 'codex'; sessionId: string; cwd: string }
export type SessionKey = Pick<SessionRef, 'agent' | 'sessionId'>
export type ExecutionMode = 'direct' | 'desktop-queue' | 'project'
export type SessionBinding = { id: string; robotId: string; session: SessionRef; executionMode: ExecutionMode; executionRevision: number; projectSessionId?: string }
export type ProvisioningInvitation = { id: string; verificationUrl?: string; qrCode?: string; expiresAt?: number }
export type ProvisioningPollDiagnostic =
  | { state: 'waiting' | 'success' | 'expired' | 'rejected' | 'unknown' | 'network' | 'invalid_response' | 'invalid_receipt' }
  | { state: 'platform_error' | 'http_error'; code: number }
export type ProvisioningStatus = { diagnostic?: ProvisioningPollDiagnostic } & (
  | { state: 'pending'; saving?: boolean }
  | { state: 'bound'; binding: SessionBinding }
  | { state: 'expired' | 'cancelled' }
  | { state: 'failed'; retryable: boolean; message: string }
)
export type RobotMessage = {
  id: number
  direction: 'in' | 'out'
  origin?: 'agent' | 'system'
  text: string
  speaker: string
  chatName: string
  occurredAt: number
}
export type RobotMessageCursor = Pick<RobotMessage, 'occurredAt' | 'id'>
export type RobotMessagePage = { items: RobotMessage[]; nextCursor?: RobotMessageCursor }
export type WorkspaceHistory = RobotMessagePage & { bindingId?: string }
export type MessageSent = (part: number, text: string, occurredAt: number) => void
export const ROBOT_MESSAGE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000
export type SessionAvailability = 'available' | 'busy' | 'unavailable' | 'unknown'
export type SessionSummary = SessionRef & {
  title: string
  availability?: SessionAvailability
  source?: 'desktop' | 'cli'
}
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

// Shape of a delivery queued by a version with per-chat bindings.
export type LegacyChatBinding = {
  chat: ChatRef
  session: SessionRef
  allowedSenderIds: string[]
  revision: string
}

export type BindInput = {
  robotId: string
  session: SessionKey
  expectedCwd?: string
}

export type TurnResult =
  | { kind: 'completed'; text: string }
  | { kind: 'approval_required' | 'session_in_use' | 'session_unavailable' | 'interrupted' | 'failed' }

export interface ChannelAdapter {
  connect(onMessage: (message: InboundMessage) => Promise<void>): Promise<void>
  disconnect(): Promise<void>
  sendText(target: ReplyTarget, text: string, isCurrent?: () => boolean, onSent?: MessageSent): Promise<boolean | void>
}

export interface AgentAdapter {
  listSessions(options?: { includeActive?: boolean }): Promise<SessionSummary[]>
  continueSession(session: SessionRef, text: string, signal: AbortSignal): Promise<TurnResult>
}

export interface ProjectAgent extends Pick<AgentAdapter, 'continueSession'> {
  fork(session: SessionRef): Promise<string>
}

export type DesktopQueueReadiness = 'ready' | 'busy' | 'not_loaded' | 'unsupported' | 'policy_unverified'
export type QueueRef = { session: SessionRef; clientUserMessageId: string; queueItemId?: string }
export type QueueSubmission = { kind: 'accepted'; queueItemId: string }
  | { kind: 'rejected' | 'uncertain' }
  | { kind: 'blocked'; readiness: DesktopQueueReadiness | 'revoked' }
export type QueueObservation = { kind: 'queued'; queueItemId: string }
  | { kind: 'running' | 'failed'; turnId: string }
  | { kind: 'completed'; turnId: string; text: string }
  | { kind: 'unresolved' }
export interface DesktopQueueAdapter {
  check(session: SessionRef, signal: AbortSignal, turnId?: string): Promise<DesktopQueueReadiness>
  submit(ref: QueueRef, text: string, maySubmit: () => boolean, signal: AbortSignal): Promise<QueueSubmission>
  observe(ref: QueueRef, signal: AbortSignal): Promise<QueueObservation>
  withdraw(ref: QueueRef, signal: AbortSignal): Promise<'withdrawn' | 'unconfirmed'>
}

export type BridgeState = 'stopped' | 'running' | 'starting' | 'stopping' | 'error'
export type BridgeStatus = {
  state: BridgeState
  pid: number | null
  robots: Array<{ id: string; name: string; status: 'connected' | 'disconnected' | 'stopped' | 'error' }>
  lastDelivery?: { status: string; updatedAt: number }
}

export type WorkspacePlatform = SessionRef['agent'] | 'claude'
export type WorkspaceBinding = {
  id: string
  robotId: string
  robotName: string
  channel: 'dingtalk'
  status: BridgeStatus['robots'][number]['status']
  executionMode: ExecutionMode
  executionRevision: number
}
export type WorkspaceSession = SessionSummary & { binding?: WorkspaceBinding }
export type WorkspaceSessions = { items: WorkspaceSession[]; unavailable: boolean }
export type SessionWorkspace = {
  agentStatus: SessionAvailability
  desktopReadiness?: DesktopQueueReadiness
  binding?: WorkspaceBinding
  channels: Array<{ id: 'dingtalk' | 'feishu'; setup: 'qr' | 'manual' | 'unavailable' }>
  provisioning?: ProvisioningInvitation
}
