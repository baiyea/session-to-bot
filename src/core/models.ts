export type ChatRef = { robotId: string; chatId: string };
export type SessionRef = { agent: string; sessionId: string; cwd: string };
export type SessionKey = Pick<SessionRef, 'agent' | 'sessionId'>;
export type ExecutionMode = string;
export type SessionBinding = {
  id: string;
  robotId: string;
  session: SessionRef;
  executionMode: ExecutionMode;
  executionRevision: number;
};
export type ProvisioningInvitation = {
  id: string;
  channelId?: string;
  verificationUrl?: string;
  qrCode?: string;
  expiresAt?: number;
};
export type ProvisioningPollDiagnostic =
  | {
      state:
        | 'waiting'
        | 'pin_required'
        | 'success'
        | 'expired'
        | 'rejected'
        | 'unknown'
        | 'network'
        | 'invalid_response'
        | 'invalid_receipt';
    }
  | { state: 'platform_error' | 'http_error'; code: number };
export type ProvisioningStatus = { diagnostic?: ProvisioningPollDiagnostic } & (
  | { state: 'pending'; saving?: boolean }
  | { state: 'saved'; robotId: string }
  | { state: 'bound'; binding: SessionBinding }
  | { state: 'expired' | 'cancelled' }
  | {
      state: 'failed';
      retryable: boolean;
      message: string;
      appKey?: string;
      originalCwd?: string;
      update?: { name: string; confirmation: string };
    }
);
export type RobotMessage = {
  deliveryState?: 'pending' | 'submitted' | 'waiting' | 'unknown' | 'cancelled';
  id: number;
  direction: 'in' | 'out';
  origin?: 'agent' | 'system';
  text: string;
  speaker: string;
  chatName: string;
  occurredAt: number;
};
export type RobotMessageCursor = Pick<RobotMessage, 'occurredAt' | 'id'>;
export type RobotMessagePage = { items: RobotMessage[]; nextCursor?: RobotMessageCursor };
export type WorkspaceHistory = RobotMessagePage & { bindingId?: string };
export type MessageSent = (part: number, text: string, occurredAt: number) => void;

export type SessionAvailability = 'available' | 'busy' | 'unavailable' | 'unknown';
export type SessionSummary = SessionRef & {
  title: string;
  availability?: SessionAvailability;
  source?: 'desktop' | 'cli';
};
export type ReplyTarget = { type: 'direct' | 'group'; id: string; [field: string]: unknown };

export type InboundMessage = {
  chat: ChatRef;
  chatName: string;
  senderId: string;
  senderName: string;
  messageId: string;
  text: string;
  replyTarget: ReplyTarget;
};

// Shape of a delivery queued by a version with per-chat bindings.
export type LegacyChatBinding = {
  chat: ChatRef;
  session: SessionRef;
  allowedSenderIds: string[];
  revision: string;
};

export type BindInput = {
  robotId: string;
  session: SessionKey;
  expectedCwd?: string;
};

export interface ChannelAdapter {
  connect(onMessage: (message: InboundMessage) => Promise<void>): Promise<void>;
  disconnect(): Promise<void>;
  sendText(
    target: ReplyTarget,
    text: string,
    isCurrent?: () => boolean,
    onSent?: MessageSent,
  ): Promise<boolean | void>;
}

export interface AgentAdapter {
  listSessions(options?: { includeActive?: boolean }): Promise<SessionSummary[]>;
}

export type BridgeState = 'stopped' | 'running' | 'starting' | 'stopping' | 'error';
export type BridgeStatus = {
  channels?: Array<{ id: string; setup: 'qr' | 'manual' }>;
  state: BridgeState;
  pid: number | null;
  robots: Array<{
    channelId?: string;
    id: string;
    name: string;
    nameError?: string;
    status: 'connected' | 'disconnected' | 'stopped' | 'error';
  }>;
  lastDelivery?: { status: string; updatedAt: number };
};

export type WorkspacePlatform = SessionRef['agent'];
export type WorkspaceBinding = {
  id: string;
  robotId: string;
  robotName: string;
  channel: string;
  status: BridgeStatus['robots'][number]['status'];
  executionMode: ExecutionMode;
  executionRevision: number;
};
export type WorkspaceSession = SessionSummary & { binding?: WorkspaceBinding };
export type WorkspaceSessions = { items: WorkspaceSession[]; unavailable: boolean };
export type SessionWorkspace = {
  agentStatus: SessionAvailability;
  readiness?: string;
  binding?: WorkspaceBinding;
  channels: Array<{ id: string; setup: 'qr' | 'manual' | 'unavailable' }>;
  provisioning?: ProvisioningInvitation;
};
import type { Data } from './commands.js';
export type Session = Data<'agents.session.show'>;
export type Binding = Data<'channel.bind'>;
export type StoredRobot = {
  id: string;
  name: string;
  channelId: string;
  account: string;
  credentials: Record<string, unknown>;
};
export type HistoryRow = Data<'channel.message.list'>['items'][number];
export type Cursor = NonNullable<Data<'channel.message.list'>['nextCursor']>;
export type SendTarget = ReplyTarget & {
  isCurrent(): boolean;
  onSent(text: string, time: number): void;
};
