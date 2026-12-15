import type { InboundMessage, ReplyTarget } from '../core/models.js';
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
export type MessageSent = (part: number, text: string, occurredAt: number) => void;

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

export type Payload = Record<string, unknown>;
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
export class RegistrationExpired extends Error {}
