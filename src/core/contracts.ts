export type ChatRef = { robotId: string; chatId: string }
export type SessionRef = { agent: 'codex'; sessionId: string; cwd: string }
export type SessionKey = Pick<SessionRef, 'agent' | 'sessionId'>
export type SessionBinding = { id: string; robotId: string; session: SessionRef }
export type ScannerIdentity = { corpId: string; senderId: string }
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
  senderCorpId?: string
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
  session: SessionKey
  allowedSenderIds: string[]
}

export type TurnResult =
  | { kind: 'completed'; text: string }
  | { kind: 'approval_required' | 'session_in_use' | 'session_unavailable' | 'interrupted' | 'failed' }

export interface ChannelAdapter {
  connect(onMessage: (message: InboundMessage) => Promise<void>): Promise<void>
  disconnect(): Promise<void>
  sendText(target: ReplyTarget, text: string, isCurrent?: () => boolean, onSent?: MessageSent): Promise<void>
}

export interface AgentAdapter {
  listSessions(options?: { includeActive?: boolean }): Promise<SessionSummary[]>
  continueSession(session: SessionRef, text: string, signal: AbortSignal): Promise<TurnResult>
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
  awaitingAuthorization?: boolean
}
export type WorkspaceSession = SessionSummary & { binding?: WorkspaceBinding }
export type WorkspaceSessions = { items: WorkspaceSession[]; unavailable: boolean }
export type SessionWorkspace = {
  agentStatus: SessionAvailability
  binding?: WorkspaceBinding
  channels: Array<{ id: 'dingtalk' | 'feishu'; setup: 'qr' | 'manual' | 'unavailable' }>
  provisioning?: ProvisioningInvitation
}
