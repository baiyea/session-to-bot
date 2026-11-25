'use client'

import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Binding, BridgeStatus, SessionSummary } from '../../core/contracts.ts'
import type { ControlRequest, RobotInput } from '../../core/control-protocol.ts'
import type { Chat } from '../../core/store.ts'
import SessionWorkspace from './session-workspace'

const emptyRobot: RobotInput = { name: '', appKey: '', appSecret: '' }
const stateLabel = { stopped: '已停止', running: '运行中', error: '连接异常', starting: '正在启动', stopping: '正在停止' }
const connectionLabel = { connected: '已连接', disconnected: '正在重连', stopped: '已停止', error: '连接失败' }
const deliveryLabel: Record<string, string> = {
  pending: '排队中', running: '处理中', completed: '已回复', approval_required: '需要本机审批',
  session_in_use: '会话写入被占用', session_unavailable: '会话不可用', interrupted: '已中断', failed: '处理失败',
  uncertain: '执行结果不确定', binding_changed: '绑定已变更', reply_failed: '回复失败', expired: '已过期',
}

let browserLogin: Promise<string> | undefined
function signIn() {
  return browserLogin ??= (async () => {
    const fragment = new URLSearchParams(location.hash.slice(1))
    const token = fragment.get('bootstrap')
    if (!token) return sessionStorage.getItem('stb-csrf') ?? ''
    history.replaceState(null, '', location.pathname + location.search)
    const response = await fetch('/api/bootstrap', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    })
    if (!response.ok) return ''
    const { csrf } = await response.json()
    sessionStorage.setItem('stb-csrf', csrf)
    return csrf as string
  })()
}

export default function Page() {
  const [csrf, setCsrf] = useState<string | null>(null)
  const [status, setStatus] = useState<BridgeStatus>()
  const [chats, setChats] = useState<Chat[]>([])
  const [bindings, setBindings] = useState<Binding[]>([])
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [robot, setRobot] = useState<RobotInput>(emptyRobot)
  const [testedRobot, setTestedRobot] = useState<RobotInput>()
  const verified = testedRobot === robot
  const [robotId, setRobotId] = useState('')
  const [chatId, setChatId] = useState('')
  const [sessionId, setSessionId] = useState('')
  const [allowed, setAllowed] = useState<string[]>([])
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string }>()
  const [sessionError, setSessionError] = useState('')
  const [managingRobots, setManagingRobots] = useState(false)
  const [setupSession, setSetupSession] = useState('')
  const selectedChat = chats.find(chat => chat.robotId === robotId && chat.chatId === chatId)
  const selectedSession = sessions.find(session => session.sessionId === sessionId)

  useEffect(() => { void signIn().then(setCsrf, () => setCsrf('')) }, [])

  const call = useCallback(async <T,>(command: ControlRequest): Promise<T> => {
    const response = await fetch('/api/control', {
      method: 'POST', cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-session-to-bot-csrf': csrf ?? '' },
      body: JSON.stringify(command),
    })
    if (response.status === 401) setCsrf('')
    const result = await response.json()
    if (!result.ok) throw new Error(result.message || '本机管理操作失败')
    return result.data as T
  }, [csrf])

  const refresh = useCallback(async () => {
    const [nextStatus, nextChats, nextBindings] = await Promise.all([
      call<BridgeStatus>({ command: 'status' }), call<Chat[]>({ command: 'listChats' }), call<Binding[]>({ command: 'listBindings' }),
    ])
    setStatus(nextStatus)
    setChats(nextChats)
    setBindings(nextBindings)
  }, [call])

  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await call<SessionSummary[]>({ command: 'listSessions' }))
      setSessionError('')
    } catch (error) {
      setSessionError(error instanceof Error ? error.message : '无法列出 Codex 会话')
    }
  }, [call])

  useEffect(() => {
    if (!csrf) return
    const update = () => { void refresh().catch(error => setNotice({ kind: 'error', text: error.message })) }
    update()
    void refreshSessions()
    const clock = setInterval(update, 3_000)
    return () => clearInterval(clock)
  }, [csrf, refresh, refreshSessions])

  async function run(key: string, action: () => Promise<void>, success?: string) {
    setBusy(key)
    setNotice(undefined)
    try {
      await action()
      if (success) setNotice({ kind: 'success', text: success })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '本机管理操作失败' })
    } finally { setBusy('') }
  }

  function updateRobot(field: keyof RobotInput, value: string) {
    setRobot(previous => ({ ...previous, [field]: value }))
  }

  function chooseChat(nextId: string) {
    setChatId(nextId)
    const binding = bindings.find(item => item.chat.robotId === robotId && item.chat.chatId === nextId)
    setSessionId(binding?.session.sessionId ?? setupSession)
    setAllowed(binding?.allowedSenderIds ?? [])
  }

  function submitRobot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!verified) return
    void run('save', async () => {
      await call({ command: 'saveRobot', robot })
      setRobot(emptyRobot)
      await refresh()
    }, '机器人已保存')
  }

  if (!csrf) {
    return <main className="shell compact">
      <h1>Session to Bot</h1>
      <p className="empty" role="status">{csrf === null ? '正在连接本机管理后台…' : '请从系统托盘选择「打开管理后台」。'}</p>
    </main>
  }

  return (
    <main className="shell">
      <header className="masthead">
        <div className="identity">
          <div className="logo" aria-hidden="true"><span></span><span></span><span></span></div>
          <h1>Session to Bot</h1>
        </div>
        <div className="controls">
          <span className="status" data-state={status?.state} role="status">{status ? stateLabel[status.state] : '读取状态'}</span>
          <button className="secondary" disabled={!!busy || !status || !['running', 'error'].includes(status.state)}
            onClick={() => void run('stop', async () => { await call({ command: 'stop' }); await refresh() })}>停止桥接</button>
          <button disabled={!!busy || !status || !['stopped', 'error'].includes(status.state)}
            onClick={() => void run('start', async () => { await call({ command: 'start' }); await refresh() })}>启动桥接</button>
          <button type="button" className="secondary" onClick={() => {
            if (!managingRobots) setSetupSession('')
            setManagingRobots(!managingRobots)
          }}>{managingRobots ? '返回会话' : '机器人与聊天授权'}</button>
        </div>
      </header>

      {notice && <div className="notice" data-kind={notice.kind} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}</div>}
      {!managingRobots && <SessionWorkspace call={call} preferredSession={setupSession} onManualSetup={(id, configuredRobotId) => {
        setSetupSession(id)
        setSessionId(id)
        setRobotId(configuredRobotId ?? '')
        setChatId('')
        setAllowed([])
        setManagingRobots(true)
      }} />}
      {managingRobots && <div className="workspace">
        <section className="panel" aria-labelledby="robots-heading">
          <h2 id="robots-heading">钉钉机器人</h2>
          {status?.robots.length ? <ul className="rows">
            {status.robots.map(item => <li key={item.id}>
              <div><strong>{item.name}</strong><div className="muted">{connectionLabel[item.status]}</div></div>
              <button type="button" className="text-button" onClick={() => { setRobot({ ...emptyRobot, id: item.id, name: item.name }) }}>编辑</button>
            </li>)}
          </ul> : <p className="empty">还未添加机器人。先在钉钉开放平台启用机器人与 Stream 模式。</p>}
          <form onSubmit={submitRobot}>
            <h3>{robot.id ? '更新机器人' : '添加机器人'}</h3>
            <label>机器人名称<input value={robot.name} maxLength={80} required onChange={event => updateRobot('name', event.target.value)} /></label>
            <label>App Key<input autoComplete="off" value={robot.appKey} required onChange={event => updateRobot('appKey', event.target.value)} /></label>
            <label>App Secret<input type="password" autoComplete="new-password" value={robot.appSecret} required onChange={event => updateRobot('appSecret', event.target.value)} /></label>
            <div className="actions">
              {robot.id && <button type="button" className="text-button" onClick={() => { setRobot(emptyRobot) }}>取消编辑</button>}
              <button type="button" className="secondary" disabled={!!busy || !robot.name || !robot.appKey || !robot.appSecret}
                onClick={() => void run('test', async () => { await call({ command: 'testRobot', robot }); setTestedRobot(robot) }, '钉钉连接测试通过')}>{busy === 'test' ? '正在连接…' : '测试连接'}</button>
              <button type="submit" disabled={!!busy || !verified}>保存机器人</button>
            </div>
          </form>
        </section>

        <section className="panel" aria-labelledby="bindings-heading">
          <div className="section-heading">
            <h2 id="bindings-heading">会话绑定</h2>
            <button type="button" className="text-button" onClick={() => void refreshSessions()}>刷新会话</button>
          </div>
          <p className="empty">启动桥接后，在目标单聊发消息，或在群里 @机器人，再从下方选择该聊天。</p>
          <form onSubmit={event => {
            event.preventDefault()
            if (!selectedChat || !selectedSession) return
            void run('binding', async () => {
              await call({ command: 'bind', binding: {
                chat: { robotId, chatId }, session: { agent: 'codex', sessionId }, allowedSenderIds: allowed,
              } })
              await refresh()
            }, '会话绑定已保存')
          }}>
            <label>机器人<select value={robotId} onChange={event => {
              setRobotId(event.target.value); setChatId(''); setSessionId(setupSession); setAllowed([])
            }}>
              <option value="">选择钉钉机器人</option>
              {status?.robots.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
            </select></label>
            <label>钉钉聊天<select value={chatId} disabled={!robotId} onChange={event => chooseChat(event.target.value)}>
              <option value="">选择已发现的聊天</option>
              {chats.filter(chat => chat.robotId === robotId).map(chat =>
                <option key={chat.chatId} value={chat.chatId}>{chat.name} · {chat.type === 'direct' ? '单聊' : '群聊'}</option>)}
            </select></label>
            <label>Codex 会话<select value={sessionId} onChange={event => setSessionId(event.target.value)}>
              <option value="">选择已有会话</option>
              {sessions.map(session => <option key={session.sessionId} value={session.sessionId}>{session.title}</option>)}
            </select></label>
            {selectedSession && <small className="path">{selectedSession.cwd}</small>}
            {sessionError && <p className="inline-error" role="alert">{sessionError}</p>}
            {selectedChat?.type === 'group' && <fieldset>
              <legend>允许发起任务的群成员</legend>
              <p>机器人答复会发到该群。</p>
              {selectedChat.senders.map(sender => <label className="check" key={sender.id}>
                <input type="checkbox" checked={allowed.includes(sender.id)} onChange={event => setAllowed(current =>
                  event.target.checked ? [...current, sender.id] : current.filter(id => id !== sender.id))} />{sender.name}
              </label>)}
            </fieldset>}
            <div className="actions">
              <button type="submit" disabled={!!busy || !selectedChat || !selectedSession || (selectedChat.type === 'group' && !allowed.length)}>保存绑定</button>
            </div>
          </form>
          {bindings.length > 0 && <ul className="rows bindings">
            {bindings.map(item => {
              const chat = chats.find(row => row.robotId === item.chat.robotId && row.chatId === item.chat.chatId)
              const session = sessions.find(row => row.sessionId === item.session.sessionId)
              return <li key={item.revision}>
                <div><strong>{chat?.name ?? item.chat.chatId}</strong><div className="muted">{session?.title ?? item.session.sessionId}</div></div>
                <button type="button" className="text-button" disabled={!!busy} onClick={() => void run('unbind', async () => {
                  await call({ command: 'unbind', chat: item.chat }); await refresh()
                }, '会话已解绑')}>解绑</button>
              </li>
            })}
          </ul>}
        </section>
      </div>}
      {status?.lastDelivery && <footer className="activity">最近处理 · {deliveryLabel[status.lastDelivery.status] ?? status.lastDelivery.status}
        <time dateTime={new Date(status.lastDelivery.updatedAt).toISOString()}>{new Date(status.lastDelivery.updatedAt).toLocaleString('zh-CN')}</time>
      </footer>}
    </main>
  )
}
