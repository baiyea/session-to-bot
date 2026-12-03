import { randomUUID } from 'node:crypto'
import QRCode from 'qrcode'
import type {
  ProvisioningInvitation, ProvisioningPollDiagnostic, ProvisioningStatus, SessionBinding, SessionKey, SessionRef,
} from './contracts.js'
import type { DingTalkCredentials } from './credentials.js'

export type RobotReceipt = DingTalkCredentials
export type DeviceTicket = { verificationUrl: string; expiresAt: number; deviceCode: string; intervalMs: number }
export type ReportProvisioningPoll = (diagnostic: ProvisioningPollDiagnostic) => void
export type ProvisioningProvider = {
  begin(signal: AbortSignal): Promise<DeviceTicket>
  waitForRobot(ticket: DeviceTicket, signal: AbortSignal, report?: ReportProvisioningPoll): Promise<RobotReceipt>
}

export class RegistrationExpired extends Error {}
export class RegistrationConflict extends Error {}
export class RegistrationSessionUnavailable extends Error {}
export class ReceiptStorageError extends Error {}

type Attempt = {
  session: SessionRef
  robotId: string
  controller: AbortController
  start: Promise<ProvisioningInvitation>
  invitation?: ProvisioningInvitation
  status: ProvisioningStatus
  diagnostic?: ProvisioningPollDiagnostic
  receipt?: RobotReceipt
  expiration?: NodeJS.Timeout
  work?: Promise<void>
}

function sessionKey(session: SessionKey) {
  return JSON.stringify([session.agent, session.sessionId])
}

export function createProvisioning(
  provider: ProvisioningProvider,
  persist: (id: string, session: SessionRef, receipt: RobotReceipt) => Promise<SessionBinding>,
) {
  const attempts = new Map<string, Attempt>()
  let closed = false

  function stopPending(attempt: Attempt, state: 'expired' | 'cancelled') {
    if (attempt.status.state !== 'pending' || attempt.status.saving) return
    clearTimeout(attempt.expiration)
    attempt.status = { state }
    attempt.controller.abort()
  }

  async function save(attempt: Attempt) {
    const receipt = attempt.receipt!
    attempt.status = { state: 'pending', saving: true }
    try {
      const binding = await persist(attempt.robotId, attempt.session, receipt)
      attempt.status = { state: 'bound', binding }
      attempt.receipt = undefined
    } catch (error) {
      if (error instanceof RegistrationConflict) {
        attempt.receipt = undefined
        attempt.status = { state: 'failed', retryable: false, message: '机器人或会话已绑定，请重新扫码选择其他机器人。' }
        return
      }
      attempt.status = {
        state: 'failed', retryable: true,
        message: error instanceof RegistrationSessionUnavailable
          ? '机器人已创建，原会话当前不可用。请检查项目目录，待原会话恢复后重试保存。'
          : error instanceof ReceiptStorageError
            ? '无法保存机器人凭据。请保持后台运行，检查本机数据目录和加密密钥后重试。'
            : '机器人已确认创建，保存绑定失败。可重试保存。',
      }
    }
  }

  async function wait(attempt: Attempt, ticket: DeviceTicket) {
    try {
      const receipt = await provider.waitForRobot(ticket, attempt.controller.signal, diagnostic => {
        if (!attempt.controller.signal.aborted) attempt.diagnostic = diagnostic
      })
      if (attempt.controller.signal.aborted) return
      if (Date.now() >= ticket.expiresAt) return stopPending(attempt, 'expired')
      clearTimeout(attempt.expiration)
      attempt.receipt = receipt
      await save(attempt)
    } catch (error) {
      if (attempt.controller.signal.aborted) return
      clearTimeout(attempt.expiration)
      attempt.status = error instanceof RegistrationExpired ? { state: 'expired' }
        : { state: 'failed', retryable: false, message: '钉钉扫码创建未完成，请重新发起扫码。' }
    }
  }

  function find(id: string) {
    return [...attempts.values()].find(attempt => attempt.invitation?.id === id)
  }

  function statusOf(attempt: Attempt | undefined): ProvisioningStatus | undefined {
    return attempt?.diagnostic ? { ...attempt.status, diagnostic: attempt.diagnostic } : attempt?.status
  }

  return {
    start(session: SessionRef, reservedId?: string, retained?: RobotReceipt): Promise<ProvisioningInvitation> {
      if (closed) return Promise.reject(new Error('管理后台正在退出'))
      const key = sessionKey(session)
      const current = attempts.get(key)
      if (current?.status.state === 'pending') return current.start
      if (current?.receipt) {
        current.work = save(current)
        return current.start
      }
      const id = randomUUID()
      const controller = new AbortController()
      if (retained) {
        const invitation = { id }
        const attempt: Attempt = {
          session, robotId: reservedId ?? id, controller, start: Promise.resolve(invitation),
          invitation, receipt: retained, status: { state: 'pending', saving: true },
        }
        attempts.set(key, attempt)
        attempt.work = save(attempt)
        return attempt.start
      }
      const start = Promise.resolve().then(async () => {
        const ticket = await provider.begin(controller.signal)
        const qrCode = await QRCode.toDataURL(ticket.verificationUrl, { width: 220, margin: 3 })
        controller.signal.throwIfAborted()
        const duration = ticket.expiresAt - Date.now()
        if (duration <= 0) throw new RegistrationExpired()
        const invitation = { id, verificationUrl: ticket.verificationUrl, qrCode, expiresAt: ticket.expiresAt }
        attempt.invitation = invitation
        attempt.expiration = setTimeout(() => stopPending(attempt, 'expired'), duration).unref()
        attempt.work = wait(attempt, ticket)
        return invitation
      }).catch(() => {
        if (attempts.get(key) === attempt) attempts.delete(key)
        throw new Error('无法取得钉钉二维码，请检查网络后重试。')
      })
      const attempt: Attempt = { session, robotId: reservedId ?? id, controller, start, status: { state: 'pending' } }
      attempts.set(key, attempt)
      return start
    },
    invitation(session: SessionKey) {
      const attempt = attempts.get(sessionKey(session))
      return attempt?.status.state === 'pending' || attempt?.receipt ? attempt.invitation : undefined
    },
    hasWork(session: SessionKey) {
      const attempt = attempts.get(sessionKey(session))
      return attempt?.status.state === 'pending' || !!attempt?.receipt
    },
    status(id: string) { return statusOf(find(id)) },
    cancel(id: string) {
      const attempt = find(id)
      if (attempt) stopPending(attempt, 'cancelled')
      return statusOf(attempt)
    },
    async close() {
      closed = true
      for (const attempt of attempts.values()) stopPending(attempt, 'cancelled')
      await Promise.allSettled([...attempts.values()].map(async attempt => {
        await attempt.start
        await attempt.work
      }))
      attempts.clear()
    },
  }
}
