'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ROBOT_MESSAGE_RETENTION_MS } from '../../core/contracts.ts'
import type {
  ExecutionMode, ProvisioningInvitation, ProvisioningStatus, RobotMessage, SessionKey, SessionWorkspace as WorkspaceDetail,
  WorkspaceBinding, WorkspaceHistory, WorkspacePlatform, WorkspaceSession, WorkspaceSessions,
} from '../../core/contracts.ts'
import type { ControlRequest } from '../../core/control-protocol.ts'

type Call = <T>(command: ControlRequest) => Promise<T>
type Props = { call: Call; preferredSession: string; onManualSetup(sessionId: string): void }

const platformNames = { codex: 'Codex', claude: 'Claude Code' } as const
const sourceLabels = { desktop: '桌面端', cli: 'Codex CLI', unknown: '来源未确认' } as const
const platforms = Object.keys(platformNames) as WorkspacePlatform[]
const channelNames = { dingtalk: '钉钉', feishu: '飞书' } as const
const agentLabels = { available: '可续接', busy: '处理中', unavailable: '暂不可用', unknown: '状态未知' }
const desktopLabels = { ready: '就绪', busy: '会话忙碌', not_loaded: '请在桌面打开会话', unsupported: '当前平台或版本暂不支持', policy_unverified: '无法验证受管权限' }
const robotLabels = { connected: '已连接', disconnected: '正在重连', stopped: '已停止', error: '连接失败' }
const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})
const errorMessage = (error: unknown) => error instanceof Error ? error.message : '读取会话失败'

function mergeMessages(...pages: RobotMessage[][]) {
  const cutoff = Date.now() - ROBOT_MESSAGE_RETENTION_MS
  const messages = new Map<number, RobotMessage>()
  for (const page of pages) {
    for (const message of page) {
      if (message.occurredAt > cutoff) messages.set(message.id, message)
    }
  }
  return [...messages.values()].sort((a, b) => b.occurredAt - a.occurredAt || b.id - a.id)
}

type DetailView = { detail: WorkspaceDetail; history?: WorkspaceHistory; expanded?: boolean }

function DingTalkRegistration({ invitation, session, call, onInvitation, onBack }: {
  invitation?: ProvisioningInvitation
  session: SessionKey
  call: Call
  onInvitation(invitation: ProvisioningInvitation): void
  onBack(id?: string): void
}) {
  const [status, setStatus] = useState<ProvisioningStatus>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const id = invitation?.id

  async function start() {
    setBusy(true)
    setError('')
    try {
      onInvitation(await call<ProvisioningInvitation>({ command: 'startProvisioning', channel: 'dingtalk', key: session }))
      setStatus({ state: 'pending' })
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  useEffect(() => {
    if (!id) return
    let active = true
    let pending = false
    async function check() {
      if (!id || pending) return
      pending = true
      try {
        const next = await call<ProvisioningStatus>({ command: 'provisioningStatus', id })
        if (active) { setStatus(next); setError('') }
      } catch (cause) {
        if (active) setError(errorMessage(cause))
      } finally { pending = false }
    }
    void check()
    const timer = setInterval(() => { void check() }, 1_500)
    return () => { active = false; clearInterval(timer) }
  }, [call, id])

  async function back() {
    if (!id || status?.state === 'expired' || status?.state === 'failed') return onBack(id)
    setBusy(true)
    try {
      const result = await call<ProvisioningStatus>({ command: 'cancelProvisioning', id })
      if (result.state === 'cancelled' || result.state === 'expired') onBack(id)
      else setStatus(result)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  const confirmPending = (status?.state === 'pending' && status.saving) || (invitation && !invitation.qrCode && !status)
  const canScan = invitation?.qrCode && (status === undefined || status.state === 'pending') && !confirmPending
  return <section className="session-setup" aria-labelledby="registration-title">
    <h3 id="registration-title">扫码创建钉钉机器人</h3>
    {!invitation && <p className="empty">用钉钉扫码并确认创建，机器人将自动绑定到当前会话。</p>}
    {canScan && <div className="registration-qr">
      {/* The daemon renders a local PNG for the provider’s one-time verification URL. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={invitation.qrCode} alt="钉钉扫码创建机器人的二维码" width={220} height={220} />
      <div>
        <p role="status">等待扫码</p>
        <p className="muted">在钉钉中确认创建后，这里会自动更新。</p>
        <a href={invitation.verificationUrl} target="_blank" rel="noopener noreferrer">打开钉钉授权页</a>
      </div>
    </div>}
    {confirmPending && <p className="empty" role="status">创建已确认，正在保存绑定…</p>}
    {status?.state === 'bound' && <p className="empty" role="status">机器人已绑定，正在加载详情…</p>}
    {status?.state === 'expired' && <p className="empty" role="status">二维码已过期，请重新获取。</p>}
    {status?.state === 'cancelled' && <p className="empty" role="status">扫码已取消。</p>}
    {status?.state === 'failed' && <p className="inline-error" role="alert">{status.message}</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="registration-actions">
      {!confirmPending && status?.state !== 'bound' && !(status?.state === 'failed' && status.retryable)
        && <button type="button" className="secondary" disabled={busy}
        onClick={() => void back()}>更换渠道</button>}
      {(!invitation || status?.state === 'expired' || status?.state === 'failed' || status?.state === 'cancelled') &&
        <button type="button" disabled={busy} onClick={() => void start()}>
          {busy ? '正在处理…' : status?.state === 'failed' && status.retryable ? '重试保存' : '获取钉钉二维码'}
        </button>}
    </div>
  </section>
}

function SessionDetail({ session, call, onManualSetup }: { session: WorkspaceSession } & Pick<Props, 'call' | 'onManualSetup'>) {
  const [view, setView] = useState<DetailView>()
  const [error, setError] = useState('')
  const [paging, setPaging] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [registration, setRegistration] = useState<ProvisioningInvitation | true>()
  const [dismissed, setDismissed] = useState<string>()
  const [confirmShared, setConfirmShared] = useState(false)
  const [changingMode, setChangingMode] = useState(false)
  const [modeError, setModeError] = useState('')
  const scrollArea = useRef<HTMLDivElement>(null)
  const nearLatest = useRef(true)
  const { agent, sessionId } = session

  useEffect(() => {
    let active = true
    let pending = false
    const key = { agent, sessionId }
    async function refresh() {
      if (pending) return
      pending = true
      try {
        const detail = await call<WorkspaceDetail>({ command: 'getSessionWorkspace', key })
        if (!active) return
        setView(current => {
          if (current?.detail.binding?.id !== detail.binding?.id) return { detail }
          return (current?.detail.binding?.executionRevision ?? 0) > (detail.binding?.executionRevision ?? 0)
            ? current : { ...current, detail }
        })
        setError('')
        if (!detail.binding) return
        try {
          const latest = await call<WorkspaceHistory>({ command: 'listRobotMessages', key })
          if (!active || latest.bindingId !== detail.binding.id) return
          setView(current => {
            if (current?.detail.binding?.id !== latest.bindingId ||
              (current?.detail.binding?.executionRevision ?? 0) > (detail.binding?.executionRevision ?? 0)) return current
            const history = current?.history
            const hasOverlap = history?.items.some(item => latest.items.some(recent => recent.id === item.id))
            if (current?.expanded && history && (hasOverlap || !latest.nextCursor)) {
              return { detail, expanded: true, history: { ...history, items: mergeMessages(latest.items, history.items) } }
            }
            return { detail, history: latest }
          })
          setHistoryError('')
        } catch (cause) {
          if (active) setHistoryError(errorMessage(cause))
        }
      } catch (cause) {
        if (active) setError(errorMessage(cause))
      } finally {
        pending = false
      }
    }
    void refresh()
    const timer = setInterval(() => { void refresh() }, 3_000)
    return () => { active = false; clearInterval(timer) }
  }, [call, agent, sessionId])

  async function loadOlder() {
    const history = view?.history
    if (!history?.nextCursor || paging) return
    const before = history.nextCursor
    setPaging(true)
    try {
      const older = await call<WorkspaceHistory>({
        command: 'listRobotMessages', key: { agent, sessionId }, before,
      })
      setView(current => {
        if (!current?.history || current.history.bindingId !== older.bindingId) return current
        const cursor = current.history.nextCursor
        if (cursor?.id !== before.id || cursor.occurredAt !== before.occurredAt) return current
        return { ...current, expanded: true, history: { ...older, items: mergeMessages(current.history.items, older.items) } }
      })
      setHistoryError('')
    } catch (cause) {
      setHistoryError(errorMessage(cause))
    } finally { setPaging(false) }
  }

  const detail = view?.detail
  const binding = detail?.binding
  async function changeExecutionMode(mode: ExecutionMode) {
    if (!binding || changingMode) return
    setChangingMode(true)
    setModeError('')
    try {
      const updated = await call<WorkspaceBinding>({ command: 'setExecutionMode', robotId: binding.robotId,
        bindingId: binding.id, expectedRevision: binding.executionRevision, mode,
        ...(mode === 'desktop-queue' ? { acceptSharedContext: true } : {}) })
      setView(current => current && current.detail.binding?.id === updated.id &&
        current.detail.binding.executionRevision <= updated.executionRevision
        ? { ...current, detail: { ...current.detail, binding: updated, desktopReadiness: undefined } } : current)
      setConfirmShared(false)
    } catch (cause) { setModeError(errorMessage(cause)) }
    finally { setChangingMode(false) }
  }
  const history = view?.history
  const restored = detail?.provisioning?.id !== dismissed ? detail?.provisioning : undefined
  const invitation = typeof registration === 'object' ? registration : restored
  const latestId = history?.items[0]?.id
  useLayoutEffect(() => { nearLatest.current = true }, [binding?.id])
  useLayoutEffect(() => {
    if (nearLatest.current && scrollArea.current) scrollArea.current.scrollTop = scrollArea.current.scrollHeight
  }, [latestId])
  return (
    <section className="session-detail" aria-labelledby="session-title">
      <header className="session-heading">
        <h2 id="session-title">{session.title}</h2>
        <p className="muted">{session.cwd} · {platformNames[agent]}</p>
      </header>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {!detail && !error && <p className="muted" role="status">正在读取会话…</p>}
      {detail && !binding && (registration || restored) && <DingTalkRegistration invitation={invitation}
        session={{ agent, sessionId }} call={call} onInvitation={setRegistration} onBack={id => {
          setDismissed(id)
          setRegistration(undefined)
        }} />}
      {detail && !binding && !registration && !restored && <section className="session-setup" aria-labelledby="session-setup-title">
        <h3 id="session-setup-title">选择消息渠道</h3>
        <div className="session-channels">
          {detail.channels.map(channel => <button key={channel.id} type="button" className="secondary"
            disabled={channel.setup === 'unavailable'}
            onClick={() => channel.setup === 'qr' ? setRegistration(true) : onManualSetup(sessionId)}>
            <strong>{channelNames[channel.id]}</strong>
            <span className="muted">{channel.setup === 'qr' ? '扫码创建机器人' : channel.setup === 'manual' ? '配置已有机器人' : '尚未接入'}</span>
          </button>)}
        </div>
        {detail.channels.some(channel => channel.setup === 'qr') && <button type="button" className="text-button"
          onClick={() => onManualSetup(sessionId)}>配置已有机器人</button>}
      </section>}
      {detail && binding && <>
        <div className="session-statuses" role="group" aria-label="两端状态">
          <div>
            <span className="muted">智能体会话</span>
            <strong>{platformNames[agent]}</strong>
            <span className="session-state" data-tone={detail.agentStatus === 'available' ? 'good' : 'muted'}>
              {agentLabels[detail.agentStatus]}
            </span>
          </div>
          <div>
            <span className="muted">渠道机器人</span>
            <strong>{channelNames[binding.channel]} · {binding.robotName}</strong>
            <span className="session-state" data-tone={binding.status === 'connected' ? 'good' : binding.status === 'error' ? 'error' : 'muted'}>
              {robotLabels[binding.status]}
            </span>
          </div>
        </div>
        <section className="session-setup" aria-labelledby="execution-mode-title">
          <h3 id="execution-mode-title">桌面共享</h3>
          <p className="muted" role="status">{binding.executionMode === 'desktop-queue'
            ? (detail.desktopReadiness ? desktopLabels[detail.desktopReadiness] : '正在核对桌面权限…') : '未启用'}</p>
          {confirmShared && binding.executionMode !== 'desktop-queue' ? <>
            <p>Codex 可能在回复中引用这条桌面会话的历史，以及此前来自其他钉钉聊天的内容。请确认机器人可用范围内的成员可以共享这些上下文。</p>
            <button type="button" disabled={changingMode} onClick={() => void changeExecutionMode('desktop-queue')}>确认启用共享</button>
            <button type="button" className="secondary" disabled={changingMode} onClick={() => { setConfirmShared(false); setModeError('') }}>取消</button>
          </> : <button type="button" className="secondary" disabled={changingMode} onClick={() => {
            if (binding.executionMode === 'desktop-queue') void changeExecutionMode('direct')
            else setConfirmShared(true)
          }}>{binding.executionMode === 'desktop-queue' ? '关闭共享' : '启用桌面共享'}</button>}
          {modeError && <p className="inline-error" role="alert">{modeError}</p>}
        </section>
        <section className="session-transcript" aria-labelledby="session-messages-title">
          <header className="session-message-heading">
            <h3 id="session-messages-title">机器人消息</h3><span className="muted">只读</span>
          </header>
          {historyError && <p className="inline-error" role="alert">{historyError}</p>}
          {!history && !historyError && <p className="muted" role="status">正在读取消息…</p>}
          {history?.nextCursor && <button type="button" className="secondary older-messages" disabled={paging}
            onClick={() => void loadOlder()}>{paging ? '正在读取…' : '查看更早消息'}</button>}
          {history?.items.length === 0 && <p className="empty">暂无机器人消息。消息经机器人收发后会显示在这里。</p>}
          {history && history.items.length > 0 && <div className="session-message-scroll" ref={scrollArea}
            tabIndex={0} role="group" aria-label="机器人消息列表" onScroll={event => {
              const area = event.currentTarget
              nearLatest.current = area.scrollHeight - area.scrollTop - area.clientHeight < 32
            }}>
            <ol className="session-messages">
              {[...history.items].reverse().map(message => <li key={message.id} data-direction={message.direction}>
                <div className="message-meta">
                  <span>{message.speaker} · {message.chatName} · {message.direction === 'in' ? '收到' : '发出'}</span>
                  <time dateTime={new Date(message.occurredAt).toISOString()}>{date.format(message.occurredAt)}</time>
                </div>
                <p>{message.text}</p>
              </li>)}
            </ol>
          </div>}
        </section>
      </>}
    </section>
  )
}

function PlatformSessions({ call, platform, preferred, onSelect, onManualSetup }: Pick<Props, 'call' | 'onManualSetup'> & {
  platform: WorkspacePlatform
  preferred?: string
  onSelect(sessionId: string): void
}) {
  const [sessions, setSessions] = useState<WorkspaceSessions>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    let pending = false
    async function refresh() {
      if (pending) return
      pending = true
      try {
        const result = await call<WorkspaceSessions>({ command: 'listWorkspaceSessions', agent: platform })
        if (active) { setSessions(result); setError('') }
      } catch (cause) {
        if (active) setError(errorMessage(cause))
      } finally { pending = false }
    }
    void refresh()
    if (platform === 'claude') return () => { active = false }
    const timer = setInterval(() => { void refresh() }, 8_000)
    return () => { active = false; clearInterval(timer) }
  }, [call, platform])

  const selected = sessions?.items.find(item => item.sessionId === preferred) ?? sessions?.items[0]
  const selectedId = selected?.sessionId
  useEffect(() => {
    if (selectedId && selectedId !== preferred) onSelect(selectedId)
  }, [selectedId, preferred, onSelect])
  return <>
    <nav className="session-sidebar" aria-labelledby="session-list-title">
      <h2 id="session-list-title">{platformNames[platform]} 会话</h2>
      {!sessions && !error && <p className="empty" role="status">正在读取会话…</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {sessions?.unavailable && <p className="empty">{platform === 'claude' ? 'Claude Code 尚未接入。' : 'Codex 会话暂不可用。'}</p>}
      {sessions && !sessions.unavailable && sessions.items.length === 0 && <p className="empty">暂无可选会话。</p>}
      {sessions && sessions.items.length > 0 && <ul>
        {sessions.items.map(item => <li key={item.sessionId}>
          <button type="button" aria-current={item === selected ? 'true' : undefined} onClick={() => onSelect(item.sessionId)}>
            <strong>{item.title}</strong>
            <small className="muted">
              {sourceLabels[item.source ?? 'unknown']} · {item.binding ? channelNames[item.binding.channel] + '已绑定' : '未绑定'}
            </small>
            <small className="muted">{item.cwd}</small>
          </button>
        </li>)}
      </ul>}
    </nav>
    {selected ? <SessionDetail key={selected.sessionId} session={selected} call={call} onManualSetup={onManualSetup} />
      : <section className="session-detail" aria-label="会话详情">
        <p className="muted">{platform === 'claude' ? 'Claude Code 会话接入后将在这里显示。' : '选择会话后查看状态与机器人消息。'}</p>
      </section>}
  </>
}

export default function SessionWorkspace({ call, preferredSession, onManualSetup }: Props) {
  const [platform, setPlatform] = useState<WorkspacePlatform>('codex')
  const [selection, setSelection] = useState<Partial<Record<WorkspacePlatform, string>>>({ codex: preferredSession })
  return (
    <div className="session-workspace">
      <nav className="session-sidebar platform-sidebar" aria-labelledby="platform-title">
        <h2 id="platform-title">智能体平台</h2>
        <ul>
          {platforms.map(item => <li key={item}>
            <button type="button" aria-current={item === platform ? 'true' : undefined}
              onClick={() => setPlatform(item)}>{platformNames[item]}</button>
          </li>)}
        </ul>
      </nav>
      <PlatformSessions key={platform} call={call} platform={platform} preferred={selection[platform]}
        onSelect={id => setSelection(current => ({ ...current, [platform]: id }))} onManualSetup={onManualSetup} />
    </div>
  )
}
