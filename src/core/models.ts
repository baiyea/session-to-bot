export type ChatRef = { robotId: string; chatId: string };
export type SessionRef = { agent: string; sessionId: string; cwd: string };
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

export interface AgentAdapter {
  listSessions(options?: { includeActive?: boolean }): Promise<SessionSummary[]>;
}

export type BridgeState = 'stopped' | 'running' | 'starting' | 'stopping' | 'error';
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
