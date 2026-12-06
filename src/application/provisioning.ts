import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import type {
  ProvisioningInvitation,
  ProvisioningPollDiagnostic,
  ProvisioningStatus,
  SessionBinding,
  SessionKey,
  SessionRef,
} from '../core/models.js';
import type { RobotReceipt, DeviceTicket, ProvisioningProvider } from '../core/ports.js';
export type {
  RobotReceipt,
  DeviceTicket,
  ProvisioningProvider,
  ReportProvisioningPoll,
} from '../core/ports.js';
import { RegistrationExpired } from '../lib/identity.js';
export { RegistrationExpired };
export class RegistrationConflict extends Error {}
export class RegistrationIdentityChanged extends RegistrationConflict {}
export class RegistrationSessionUnavailable extends Error {}
export class ReceiptStorageError extends Error {}
export class CredentialChange extends Error {
  constructor(
    readonly robotName: string,
    readonly previous: string,
  ) {
    super();
  }
}

type Attempt = {
  expectedRobotId?: string;
  ticket?: DeviceTicket;
  newOnly?: boolean;
  session: SessionRef | null;
  robotId: string;
  controller: AbortController;
  start: Promise<ProvisioningInvitation>;
  invitation?: ProvisioningInvitation;
  status: ProvisioningStatus;
  diagnostic?: ProvisioningPollDiagnostic;
  originalCwd?: string;
  previous?: string;
  receipt?: RobotReceipt;
  expiration?: NodeJS.Timeout;
  work?: Promise<void>;
};

function sessionKey(session: SessionKey) {
  return JSON.stringify([session.agent, session.sessionId]);
}

export function createProvisioning(
  provider: ProvisioningProvider,
  persist: (
    id: string,
    session: SessionRef | null,
    receipt: RobotReceipt,
    previous?: string,
    newOnly?: boolean,
    expectedRobotId?: string,
  ) => Promise<SessionBinding | string>,
  publicId: (receipt: RobotReceipt) => string,
  qrOnly = false,
) {
  const attempts = new Map<string, Attempt>();
  let closed = false;

  function stopPending(attempt: Attempt, state: 'expired' | 'cancelled') {
    if (attempt.status.state !== 'pending' || attempt.status.saving) return;
    clearTimeout(attempt.expiration);
    attempt.ticket = undefined;
    attempt.status = { state };
    attempt.controller.abort();
    if (!attempt.session) attempts.delete(attempt.robotId);
  }

  async function save(attempt: Attempt) {
    clearTimeout(attempt.expiration);
    const receipt = attempt.receipt!;
    const previous = attempt.previous;
    attempt.previous = undefined;
    attempt.status = { state: 'pending', saving: true };
    try {
      const binding = await persist(
        attempt.robotId,
        attempt.session,
        receipt,
        previous,
        attempt.newOnly,
        attempt.expectedRobotId,
      );
      attempt.status =
        typeof binding === 'string'
          ? { state: 'saved', robotId: binding }
          : { state: 'bound', binding };
      attempt.receipt = undefined;
    } catch (error) {
      if (error instanceof RegistrationConflict) {
        attempt.receipt = undefined;
        attempt.status = {
          state: 'failed',
          retryable: false,
          message:
            error instanceof RegistrationIdentityChanged
              ? '扫码身份与原机器人不一致，请使用原账号重新扫码。'
              : '机器人或会话已绑定，请重新扫码选择其他机器人。',
        };
        return;
      }
      const change = error instanceof CredentialChange ? error : undefined;
      attempt.previous = change?.previous;
      attempt.status = {
        state: 'failed',
        retryable: true,
        appKey: publicId(receipt),
        originalCwd: attempt.originalCwd,
        update: change && { name: change.robotName, confirmation: randomUUID() },
        message: change
          ? '扫码返回的密钥与本机不同。确认后将更新本机凭据，桥接运行时会重新连接该机器人。'
          : error instanceof RegistrationSessionUnavailable
            ? '上次保存时会话不可用或目录已变更。请核对目标目录，再确认绑定。'
            : error instanceof ReceiptStorageError
              ? '无法保存机器人凭据。请保持后台运行，检查本机数据目录和加密密钥后重试。'
              : '机器人已确认创建，保存失败。可重试保存。',
      };
    } finally {
      if (!attempt.session) expireListResult(attempt);
    }
  }

  // Independent list operations have no session key to replace an abandoned result.
  function expireListResult(attempt: Attempt) {
    clearTimeout(attempt.expiration);
    attempt.expiration = setTimeout(() => attempts.delete(attempt.robotId), 30 * 60_000).unref();
  }

  async function wait(attempt: Attempt, ticket: DeviceTicket) {
    if (provider.submitPin) attempt.ticket = ticket;
    try {
      const receipt = await provider.waitForRobot(ticket, attempt.controller.signal, diagnostic => {
        if (!attempt.controller.signal.aborted) attempt.diagnostic = diagnostic;
      });
      if (attempt.controller.signal.aborted) return;
      if (Date.now() >= ticket.expiresAt) return stopPending(attempt, 'expired');
      clearTimeout(attempt.expiration);
      attempt.receipt = receipt;
      await save(attempt);
    } catch (error) {
      if (attempt.controller.signal.aborted) return;
      clearTimeout(attempt.expiration);
      if (!attempt.session) expireListResult(attempt);
      attempt.status =
        error instanceof RegistrationExpired
          ? { state: 'expired' }
          : { state: 'failed', retryable: false, message: '扫码创建未完成，请重新发起扫码。' };
    } finally {
      attempt.ticket = undefined;
    }
  }

  function find(id: string) {
    return [...attempts.values()].find(attempt => attempt.invitation?.id === id);
  }

  function statusOf(attempt: Attempt | undefined): ProvisioningStatus | undefined {
    return attempt?.diagnostic
      ? { ...attempt.status, diagnostic: attempt.diagnostic }
      : attempt?.status;
  }

  return {
    start(
      session: SessionRef | null,
      reservedId?: string,
      retained?: RobotReceipt,
      originalCwd?: string,
      newOnly = false,
      expectedRobotId?: string,
    ): Promise<ProvisioningInvitation> {
      if (closed) return Promise.reject(new Error('管理后台正在退出'));
      const id = randomUUID();
      const key = session ? sessionKey(session) : id;
      const current = attempts.get(key);
      if (current && newOnly) current.newOnly = true;
      if (current?.receipt) return Promise.resolve({ id: current.invitation!.id });
      if (current?.status.state === 'pending') {
        if (current.session?.cwd === session?.cwd) return current.start;
        stopPending(current, 'cancelled');
      }
      const controller = new AbortController();
      if (retained) {
        const invitation = { id };
        const attempt: Attempt = {
          newOnly,
          session,
          robotId: reservedId ?? id,
          controller,
          start: Promise.resolve(invitation),
          invitation,
          receipt: retained,
          originalCwd,
          status: {
            state: 'failed',
            retryable: true,
            appKey: publicId(retained),
            originalCwd,
            message: '已有待保存的授权，请核对机器人和目录后确认。',
          },
        };
        attempts.set(key, attempt);
        return attempt.start;
      }
      const start = Promise.resolve()
        .then(async () => {
          const ticket = await provider.begin(controller.signal);
          const qrCode = await QRCode.toDataURL(ticket.verificationUrl, { width: 220, margin: 3 });
          controller.signal.throwIfAborted();
          const duration = ticket.expiresAt - Date.now();
          if (duration <= 0) throw new RegistrationExpired();
          const invitation = {
            id,
            ...(qrOnly ? {} : { verificationUrl: ticket.verificationUrl }),
            qrCode,
            expiresAt: ticket.expiresAt,
          };
          attempt.invitation = invitation;
          attempt.expiration = setTimeout(() => stopPending(attempt, 'expired'), duration).unref();
          attempt.work = wait(attempt, ticket);
          return invitation;
        })
        .catch(() => {
          if (attempts.get(key) === attempt) attempts.delete(key);
          throw new Error('无法取得二维码，请检查网络后重试。');
        });
      const attempt: Attempt = {
        newOnly,
        expectedRobotId,
        session,
        originalCwd: session?.cwd,
        robotId: reservedId ?? id,
        controller,
        start,
        status: { state: 'pending' },
      };
      attempts.set(key, attempt);
      return start;
    },
    submitPin(id: string, pin: string) {
      const attempt = find(id);
      if (
        !provider.submitPin ||
        !attempt?.ticket ||
        attempt.status.state !== 'pending' ||
        attempt.status.saving ||
        attempt.diagnostic?.state !== 'pin_required' ||
        Date.now() >= attempt.ticket.expiresAt ||
        !/^[0-9]{1,12}$/.test(pin)
      )
        return false;
      try {
        provider.submitPin(attempt.ticket, pin);
        attempt.diagnostic = { state: 'waiting' };
        return true;
      } catch {
        return false;
      }
    },
    retry(id: string, expectedCwd?: string, confirmation?: string) {
      const attempt = find(id);
      if (
        !closed &&
        attempt?.receipt &&
        attempt.status.state === 'failed' &&
        attempt.status.update?.confirmation === confirmation &&
        (attempt.session ? !!expectedCwd : expectedCwd === undefined)
      ) {
        if (attempt.session) attempt.session = { ...attempt.session, cwd: expectedCwd! };
        attempt.work = save(attempt);
      }
      return statusOf(attempt);
    },
    async discard(id: string, remove: (robotId: string) => Promise<void>) {
      const attempt = find(id);
      if (attempt?.receipt && attempt.status.state === 'failed') {
        if (attempt.session) await remove(attempt.robotId);
        clearTimeout(attempt.expiration);
        attempts.delete(attempt.session ? sessionKey(attempt.session) : id);
        return { state: 'cancelled' } as const;
      }
      return statusOf(attempt);
    },
    invitation(session: SessionKey) {
      const attempt = attempts.get(sessionKey(session));
      return attempt?.status.state === 'pending' || attempt?.receipt
        ? attempt.invitation
        : undefined;
    },
    hasWork(session: SessionKey) {
      const attempt = attempts.get(sessionKey(session));
      return attempt?.status.state === 'pending' || !!attempt?.receipt;
    },
    status(id: string) {
      return statusOf(find(id));
    },
    cancel(id: string) {
      const attempt = find(id);
      if (attempt) stopPending(attempt, 'cancelled');
      return statusOf(attempt);
    },
    async close() {
      closed = true;
      for (const attempt of attempts.values()) stopPending(attempt, 'cancelled');
      await Promise.allSettled(
        [...attempts.values()].map(async attempt => {
          await attempt.start;
          await attempt.work;
          clearTimeout(attempt.expiration);
        }),
      );
      attempts.clear();
    },
  };
}
