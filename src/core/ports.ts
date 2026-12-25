import type { InboundMessage } from './models.js';
import type { Session, StoredRobot, SendTarget } from './models.js';
import type { Data } from './commands.js';
import type { ZodType } from 'zod';
export type AgentResult =
  { success: true; text: string } | { success: false; code: string; message: string };
export interface Agent {
  executionHint?: string;
  intakeReceipt?: string;
  id: string;
  name: string;
  listSessions(): Promise<Session[]>;
  getSession(id: string): Promise<Session>;
  sendMessage(
    sessionId: string,
    text: string,
    onProgress?: (text: string) => void,
  ): Promise<AgentResult>;
}
export type AuthResult =
  | Exclude<Data<'channel.robot.add'>, { state: 'success' }>
  | { state: 'success'; robot: Omit<StoredRobot, 'id' | 'channelId'> };
export interface ChannelAuth {
  start(input?: unknown): Promise<AuthResult>;
  status?(id: string): Promise<AuthResult>;
  submitPin?(id: string, pin: string): Promise<AuthResult>;
  cancel?(id: string): Promise<void>;
}
export interface ChannelConnection {
  executionReceipts?: boolean;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  generation?(): number;
  failed?(): boolean;
  sendMessage(target: SendTarget, text: string): Promise<void>;
}
export interface Channel {
  description: Data<'channel.list'>[number];
  publicAppId?(robot: StoredRobot): string | undefined;
  schema: ZodType;
  auth: ChannelAuth;
  test(robot: StoredRobot): Promise<void>;
  create(
    robot: StoredRobot,
    receive: (event: InboundMessage) => void,
    state: { read(): unknown; save(value: unknown): Promise<void> },
  ): ChannelConnection;
}
export interface WebLifecycle {
  open(): Promise<string>;
  close(): Promise<void>;
}
