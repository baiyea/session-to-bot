import type {
  AgentAdapter,
  SessionRef,
  SessionKey,
  SessionBinding,
  ChannelAdapter,
  InboundMessage,
  ReplyTarget,
  ProvisioningPollDiagnostic,
  RobotMessageCursor,
  RobotMessagePage,
  BridgeStatus,
  RobotMessage,
  LegacyChatBinding,
} from './models.js';
export type Payload = Record<string, unknown>;
export type Outcome = {
  status:
    | 'completed'
    | 'failed'
    | 'busy'
    | 'uncertain'
    | 'approval_required'
    | 'unsupported'
    | 'not_loaded'
    | 'withdrawn';
  text: string;
};
export type Task = { attemptId: string; session: SessionRef; text: string; checkpoint: Payload };
export type Context = {
  signal: AbortSignal;
  isCurrent(): boolean;
  saveCheckpoint(value: Payload): void;
};
export interface AgentPort extends AgentAdapter {
  id: string;
  name: string;
  mode: string;
  inspect?(session: SessionRef, signal: AbortSignal): Promise<string>;
  prepare(attemptId: string): Payload;
  start(task: Task, context: Context): Promise<Outcome>;
  recover?(task: Task, context: Context): Promise<Outcome>;
  cancel?(task: Task): Promise<boolean>;
}
export type Robot = { id: string; name: string; channelId: string };
export type RobotReceipt = Payload;
export type DeviceTicket = {
  verificationUrl: string;
  expiresAt: number;
  deviceCode: string;
  intervalMs: number;
};
export type ReportProvisioningPoll = (diagnostic: ProvisioningPollDiagnostic) => void;
export interface ProvisioningProvider {
  submitPin?(ticket: DeviceTicket, pin: string): void;
  begin(signal: AbortSignal): Promise<DeviceTicket>;
  waitForRobot(
    ticket: DeviceTicket,
    signal: AbortSignal,
    report?: ReportProvisioningPoll,
  ): Promise<Payload>;
}
export interface ChannelPort {
  qrOnly?: boolean;
  id: string;
  name: string;
  pendingName: string;
  needsName(name: string): boolean;
  validate(fields: Payload): Payload;
  account(secret: Payload): string;
  publicId(secret: Payload): string;
  lookup?(secret: Payload, signal: AbortSignal): Promise<string | undefined>;
  publicError(error: unknown): string;
  provisioner?: ProvisioningProvider;
  connection(
    robotId: string,
    secret: Payload,
    onConnected?: () => void,
    onFailed?: () => void,
  ): ChannelAdapter & { readonly connected: boolean };
}
export interface CredentialVault {
  get(id: string): Promise<Payload | null>;
  set(id: string, secret: Payload): Promise<void>;
  delete(id: string): Promise<void>;
}
export type Delivery = {
  windowed?: boolean;
  id: number;
  message: InboundMessage;
  binding: SessionBinding;
  status: string;
  attemptId: string;
  checkpoint: Payload;
  result: Outcome;
};
export interface DeliveryRepository {
  windowed: {
    claim(
      job: Delivery,
    ): { id: number; text: string; target: ReplyTarget; deadline: number } | undefined;
    submitted(id: number): void;
    skipped(id: number): void;
    settle(deliveryId: number): void;
  };
  accept(message: InboundMessage): void;
  pendingSessions(): string[];
  pendingFor(key: string): Delivery | undefined;
  beginExecution(id: number, attemptId: string, checkpoint: Payload): boolean;
  checkpoint(id: number, attemptId: string, value: Payload): void;
  saveResult(id: number, result: Outcome): boolean;
  beginReply(id: number): boolean;
  requestCancellations(robotId?: string): void;
  finish(id: number, status: string): void;
  recordSent(
    id: number,
    part: number,
    text: string,
    at: number,
    origin?: RobotMessage['origin'],
  ): void;
  isCurrentBinding(binding: SessionBinding | LegacyChatBinding): boolean;
}
export interface Repository extends DeliveryRepository {
  cursors: { read(robotId: string): string; write(robotId: string, cursor: string): void };
  listRobots(): Robot[];
  robotAccount(id: string): unknown;
  robotByAccount(account: string, channelId: string): Robot | undefined;
  addRobot(robot: Robot, account: string, secret?: Payload): void;
  updateRobot(robot: Robot, account: string, secret?: Payload): void;
  provisionRobot(
    robot: Robot,
    account: string,
    session: SessionRef,
    mode: string,
    secret?: Payload,
  ): SessionBinding;
  listChats(): unknown;
  listSessionBindings(agent?: string): SessionBinding[];
  getSessionBinding(key: SessionKey): SessionBinding | undefined;
  getRobotBinding(id: string): SessionBinding | undefined;
  bindSession(id: string, session: SessionRef, mode: string): SessionBinding;
  unbindSession(id: string, bindingId?: string): boolean;
  listRobotMessages(id: string, before?: RobotMessageCursor): RobotMessagePage;
  lastDelivery(): BridgeStatus['lastDelivery'];
  pendingRegistrationId(key: SessionKey): string | undefined;
  registrationChannel(id: string): { channelId: string; newOnly: boolean } | undefined;
  releaseRegistration(id: string): void;
  registrationCwd(id: string): string | undefined;
  setRegistrationCwd(id: string, cwd: string): void;
  reserveRegistration(key: SessionKey, channelId: string, newOnly: boolean): string;
}
import type { Session, StoredRobot, SendTarget } from './models.js';
import type { Data } from './commands.js';
import type { ZodType } from 'zod';
export type AgentResult =
  { success: true; text: string } | { success: false; code: string; message: string };
export interface Agent {
  id: string;
  name: string;
  listSessions(): Promise<Session[]>;
  getSession(id: string): Promise<Session>;
  sendMessage(sessionId: string, text: string): Promise<AgentResult>;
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
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  sendMessage(target: SendTarget, text: string): Promise<void>;
}
export interface Channel {
  description: Data<'channel.list'>[number];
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
