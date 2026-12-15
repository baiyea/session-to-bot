import type {
  BindInput,
  RobotMessageCursor,
  SessionKey,
  SessionRef,
  WorkspacePlatform,
} from './models.js';
export type RobotInput = {
  id?: string;
  name: string;
  channelId?: string;
  fields?: Record<string, unknown>;
  [field: string]: unknown;
};
export type RuntimeRequest =
  | {
      command:
        | 'status'
        | 'capabilities'
        | 'quiesce'
        | 'start'
        | 'stop'
        | 'shutdown'
        | 'openWeb'
        | 'listRobots'
        | 'listChats'
        | 'listSessions'
        | 'listBindings';
    }
  | { command: 'testRobot' | 'saveRobot'; robot: RobotInput; session?: SessionRef }
  | { command: 'getRobotAppId' | 'retryRobotName'; robotId: string }
  | { command: 'bind'; binding: BindInput }
  | { command: 'unbind'; robotId: string; bindingId?: string }
  | { command: 'listWorkspaceSessions'; agent: WorkspacePlatform; refresh?: boolean }
  | { command: 'getSessionWorkspace'; key: SessionKey }
  | { command: 'listRobotMessages'; key: SessionKey; before?: RobotMessageCursor }
  | {
      command: 'startProvisioning';
      channel: string;
      robotId?: string;
      newOnly?: boolean;
      key: SessionKey | null;
      expectedCwd?: string;
    }
  | { command: 'retryProvisioning'; id: string; expectedCwd?: string; confirmation?: string }
  | { command: 'submitProvisioningPin'; id: string; pin: string }
  | { command: 'provisioningStatus' | 'cancelProvisioning' | 'discardProvisioning'; id: string };

export type UpgradeControlRequest =
  | { command: 'pauseUpgrade'; token: string; timeoutMs?: number }
  | { command: 'upgradeHealth' | 'shutdownUpgrade'; token: string }
  | { command: 'resumeUpgrade'; token: string; wasRunning: boolean };

export type ControlRequest = RuntimeRequest | UpgradeControlRequest;

export type ControlResponse =
  { ok: true; data?: unknown } | { ok: false; code: string; message: string };
export type ControlHandler = (request: ControlRequest) => Promise<ControlResponse>;
