'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  BridgeStatus,
  ProvisioningInvitation,
  ProvisioningStatus,
  SessionBinding,
  SessionSummary,
  WorkspaceSessions,
} from '../../core/models.ts';
import type { ControlRequest, RobotInput } from '../../infrastructure/ipc/control-protocol.ts';
import codexIcon from './robot-codex.png';
import { RobotDetail, RobotList } from './robot-workspace';
import SessionDetail from './session-workspace';
import { SessionList, sessionTitle } from './session-list';
import {
  CreateButtons,
  bridgeStartLabel,
  channelName,
  legacyChannels,
  feishuSetup,
  permissions,
  duplicates,
  Modal,
  Search,
} from './workspace-ui';
import { Icon } from './icons';
import claudeIcon from './claude.png';
import './robot-management.css';

const emptyRobot: RobotInput = { name: '', appKey: '', appSecret: '' };
const stateLabel = {
  stopped: '已停止',
  running: '运行中',
  error: '连接异常',
  starting: '正在启动',
  stopping: '正在停止',
};
const deliveryLabel: Record<string, string> = {
  pending: '排队中',
  running: '处理中',
  completed: '已回复',
  approval_required: '需要本机审批',
  session_in_use: '会话写入被占用',
  session_unavailable: '会话不可用',
  interrupted: '已中断',
  failed: '处理失败',
  uncertain: '执行结果不确定',
  binding_changed: '绑定已变更',
  reply_failed: '回复失败',
  reply_waiting: '回复待补发',
  expired: '已过期',
};

let browserLogin: Promise<string> | undefined;
function signIn() {
  return (browserLogin ??= (async () => {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const token = fragment.get('bootstrap');
    if (!token) return sessionStorage.getItem('stb-csrf') ?? '';
    history.replaceState(null, '', location.pathname + location.search);
    const response = await fetch('/api/bootstrap', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) return '';
    const { csrf } = await response.json();
    sessionStorage.setItem('stb-csrf', csrf);
    return csrf as string;
  })());
}

type Tab = string;
type Capabilities = { agents: { id: string; name: string }[] };
type Robot = BridgeStatus['robots'][number];
type Panel =
  | { type: 'bridge' }
  | { type: 'form'; preferred?: SessionSummary }
  | { type: 'assign'; session: SessionSummary; pending?: string }
  | { type: 'unbind'; robot: Robot; binding: SessionBinding };

const headings: Record<string, string> = {
  robots: '机器人列表',
  codex: 'Codex 会话',
  claude: 'Claude Code 会话',
};
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : '本机管理操作失败';

function poll(update: () => Promise<void>, interval: number) {
  let active = true;
  let timer: ReturnType<typeof setTimeout>;
  async function tick() {
    await update();
    if (active) timer = setTimeout(tick, interval);
  }
  void tick();
  return () => {
    active = false;
    clearTimeout(timer);
  };
}

export default function Page() {
  const [csrf, setCsrf] = useState<string | null>(null);
  const [status, setStatus] = useState<BridgeStatus>();
  const [bindings, setBindings] = useState<SessionBinding[]>([]);
  const [all, setAll] = useState<Record<string, WorkspaceSessions>>({});
  const [caps, setCaps] = useState<Capabilities>({
    agents: [
      { id: 'codex', name: 'Codex' },
      { id: 'claude', name: 'Claude Code' },
    ],
  });
  const [statusError, setStatusError] = useState('');
  const [sessionError, setSessionError] = useState('');
  const [tab, setTab] = useState<Tab>('robots');
  const [queries, setQueries] = useState<Record<string, string>>({
    robots: '',
    codex: '',
    claude: '',
  });
  const [robotId, setRobotId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [panel, setPanel] = useState<Panel>();
  const [robot, setRobot] = useState<RobotInput>(emptyRobot);
  const [testedRobot, setTestedRobot] = useState<RobotInput>();
  const [identity, setIdentity] = useState<{ robotId: string; appId: string | null }>();
  const [invitation, setInvitation] = useState<ProvisioningInvitation>();
  const [registration, setRegistration] = useState<ProvisioningStatus>();
  const [target, setTarget] = useState('');
  const [fromList, setFromList] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string }>();
  const statusVersion = useRef(0);
  const sessionVersion = useRef(0);
  const positions = useRef<Record<string, number>>({ robots: 0, codex: 0, claude: 0 });
  const locate = useRef(false);
  const directory = useRef<HTMLDivElement>(null);
  const robots = status?.robots ?? [];
  const channels = status?.channels ?? legacyChannels;
  const setup = (channel = 'dingtalk') => channels.find(item => item.id === channel)?.setup;
  const formChannel = robot.channelId ?? 'dingtalk';
  const weixin = formChannel === 'weixin';
  const formName = channelName(formChannel);
  const appLabel = formChannel === 'feishu' ? 'App ID' : 'App Key';
  const byRobot = new Map(bindings.map(binding => [binding.robotId, binding]));
  const names = new Map(robots.map(item => [item.id, item.name]));
  const platform = tab === 'robots' ? (byRobot.get(robotId)?.session.agent ?? 'codex') : tab;
  const workspace = all[platform];
  const owners = new Map(
    bindings
      .filter(binding => binding.session.agent === platform)
      .map(binding => [binding.session.sessionId, names.get(binding.robotId) ?? binding.robotId]),
  );
  const sessions = workspace?.items ?? [];
  const byId = new Map(sessions.map(item => [item.sessionId, item]));
  const title = (id: string, p = platform) => {
    const item = all[p]?.items.find(x => x.sessionId === id);
    return item ? sessionTitle(item) : id;
  };
  const selected = robots.find(item => item.id === robotId);
  const binding = byRobot.get(robotId);
  const boundId = binding?.session.sessionId;
  const session = byId.get(sessionId);
  const query = (queries[tab] ?? '').trim().toLowerCase();
  const repeatedNames = duplicates(robots.map(item => item.name));

  useEffect(() => {
    void signIn().then(setCsrf, () => setCsrf(''));
  }, []);
  const call = useCallback(
    async <T,>(command: ControlRequest): Promise<T> => {
      const response = await fetch('/api/control', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', 'x-session-to-bot-csrf': csrf ?? '' },
        body: JSON.stringify(command),
      });
      if (response.status === 401) setCsrf('');
      const result = await response.json();
      if (!result.ok) throw new Error(result.message || '本机管理操作失败');
      return result.data as T;
    },
    [csrf],
  );

  useEffect(() => {
    if (!robotId || tab !== 'robots') return;
    let active = true;
    void call<string | null>({ command: 'getRobotAppId', robotId })
      .catch(() => null)
      .then(appId => {
        if (active) setIdentity({ robotId, appId });
      });
    return () => {
      active = false;
    };
  }, [call, robotId, tab]);

  const refresh = useCallback(async () => {
    const version = ++statusVersion.current;
    try {
      const [next, links] = await Promise.all([
        call<BridgeStatus>({ command: 'status' }),
        call<SessionBinding[]>({ command: 'listBindings' }),
      ]);
      if (version !== statusVersion.current) return;
      setStatus(next);
      setBindings(links);
      setStatusError('');
      setRobotId(id => id || next.robots[0]?.id || '');
    } catch (error) {
      if (version === statusVersion.current) setStatusError(errorMessage(error));
    }
  }, [call]);

  useEffect(() => {
    if (csrf) void call<Capabilities>({ command: 'capabilities' }).then(setCaps, () => {});
  }, [call, csrf]);
  const refreshSessions = useCallback(
    async (force = false) => {
      const version = ++sessionVersion.current;
      try {
        const next = await call<WorkspaceSessions>({
          command: 'listWorkspaceSessions',
          agent: platform,
          refresh: force,
        });
        if (version !== sessionVersion.current) return;
        setAll(old => ({ ...old, [platform]: next }));
        setSessionError(
          next.unavailable
            ? platform === 'claude'
              ? 'Claude Code 会话暂不可用，请检查本机 CLI 和登录状态。'
              : 'Codex 会话暂不可用，请启动 ChatGPT Desktop 并打开 Codex 会话。'
            : '',
        );
      } catch (error) {
        if (version === sessionVersion.current) setSessionError(errorMessage(error));
      }
    },
    [call, platform],
  );

  useEffect(() => {
    if (!csrf) return;
    setSessionError('');
    const stopStatus = poll(refresh, 3000);
    const stopSessions = poll(refreshSessions, 8000);
    return () => {
      stopStatus();
      ++sessionVersion.current;
      stopSessions();
    };
  }, [csrf, refresh, refreshSessions]);

  useLayoutEffect(() => {
    const area = directory.current;
    if (!area?.clientHeight) return;
    area.scrollTop = positions.current[tab];
    if (locate.current) {
      const row = area.querySelector<HTMLElement>('[aria-current=true]');
      if (
        row &&
        (row.offsetTop < area.scrollTop ||
          row.offsetTop + row.offsetHeight > area.scrollTop + area.clientHeight)
      ) {
        area.scrollTop = row.offsetTop - area.clientHeight / 2;
      }
      if (row) locate.current = false;
    }
  }, [tab, robotId, sessionId, selected?.id, session?.sessionId]);

  function show(next?: Panel) {
    setNotice(undefined);
    if (panel?.type === 'form') {
      setInvitation(undefined);
      setRegistration(undefined);
      setRobot(emptyRobot);
      setTestedRobot(undefined);
    }
    setPanel(next);
  }

  function navigate(next: Tab, id?: string) {
    if (id) {
      const name = next === 'robots' ? names.get(id) : title(id);
      if (
        next !== tab &&
        !name?.toLowerCase().includes((queries[next] ?? '').trim().toLowerCase())
      ) {
        setQueries(previous => ({ ...previous, [next]: '' }));
      }
      if (next === 'robots') setRobotId(id);
      else {
        setSessionId(id);
        setFromList(tab !== 'robots');
      }
      locate.current = true;
    }
    if (!id && next !== tab) setSessionId('');
    setTab(next);
    show();
  }

  async function run(action: string, operation: () => Promise<void>, success?: string) {
    if (busy) return;
    setBusy(action);
    setNotice(undefined);
    try {
      await operation();
      if (success) setNotice({ kind: 'success', text: success });
    } catch (error) {
      setNotice({ kind: 'error', text: errorMessage(error) });
    } finally {
      setBusy('');
    }
  }

  const preferred = panel?.type === 'form' ? panel.preferred : undefined;
  const savingReceipt = registration?.state === 'pending' && registration.saving;
  const retryReceipt = registration?.state === 'failed' && registration.retryable;

  function startRegistration(channel: string, target?: SessionSummary, robotId?: string) {
    void run('qr', async () => {
      const next = await call<ProvisioningInvitation>({
        command: 'startProvisioning',
        newOnly: !!target || channel === 'feishu',
        robotId,
        channel,
        key: target ? { agent: target.agent, sessionId: target.sessionId } : null,
        expectedCwd: target?.cwd,
      });
      const actual = next.channelId ?? 'dingtalk';
      if (actual !== channel) {
        setRobot({ ...emptyRobot, channelId: actual });
        setTestedRobot(undefined);
        setNotice({ kind: 'error', text: `已有${channelName(actual)}授权，请先取消或完成保存。` });
      }
      setInvitation(next);
      setRegistration({ state: 'pending' });
    });
  }

  function edit(channel: string, target?: SessionSummary, item?: Robot) {
    show({ type: 'form', preferred: target });
    setRobot({ ...emptyRobot, channelId: channel, id: item?.id, name: item?.name ?? '' });
    if ((!item || channel === 'weixin') && setup(channel) === 'qr')
      startRegistration(channel, target, item?.id);
  }

  useEffect(() => {
    if (!invitation || registration?.state !== 'pending' || busy) return;
    let active = true;
    const stop = poll(async () => {
      try {
        const next = await call<ProvisioningStatus>({
          command: 'provisioningStatus',
          id: invitation.id,
        });
        if (active) setRegistration(next);
      } catch (error) {
        if (active) setNotice({ kind: 'error', text: errorMessage(error) });
      }
    }, 1500);
    return () => {
      active = false;
      stop();
    };
  }, [call, invitation, registration?.state, busy]);

  function savedRobot(id: string) {
    if (preferred) show();
    else {
      navigate('robots', id);
      setQueries(previous => ({ ...previous, robots: '' }));
    }
    setNotice({ kind: 'success', text: preferred ? '机器人已绑定' : '机器人已保存' });
    void refresh();
    void refreshSessions();
  }

  useEffect(() => {
    if (busy) return;
    if (registration?.state === 'saved') savedRobot(registration.robotId);
    if (registration?.state === 'bound') savedRobot(registration.binding.robotId);
  }, [registration, busy]);

  function retryRegistration() {
    if (!invitation || !retryReceipt || targetBlocked) return;
    void run('retry', async () => {
      setRegistration(
        await call<ProvisioningStatus>({
          command: 'retryProvisioning',
          id: invitation.id,
          expectedCwd: preferred?.cwd,
          confirmation: registration.update?.confirmation,
        }),
      );
    });
  }

  async function cancelRegistration(discard = false) {
    if (!invitation) return true;
    const result = await call<ProvisioningStatus>({
      command: discard ? 'discardProvisioning' : 'cancelProvisioning',
      id: invitation.id,
    });
    setRegistration(result);
    return (
      result.state === 'cancelled' ||
      result.state === 'expired' ||
      (result.state === 'failed' && !result.retryable)
    );
  }

  function closePanel() {
    if (!invitation || (retryReceipt && preferred)) show();
    else
      void run('cancel', async () => {
        if (await cancelRegistration(retryReceipt)) show();
      });
  }

  function updateRobot(field: keyof RobotInput, value: string) {
    setNotice(undefined);
    setTestedRobot(undefined);
    setRobot(previous => ({ ...previous, [field]: value }));
  }

  function submitRobot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (testedRobot !== robot) return;
    void run('save', async () => {
      if (!(await cancelRegistration())) return;
      const saved = await call<{ id: string }>({
        command: 'saveRobot',
        robot,
        session: preferred && {
          agent: preferred.agent,
          sessionId: preferred.sessionId,
          cwd: preferred.cwd,
        },
      });
      setIdentity({ robotId: saved.id, appId: robot.appKey.trim() });
      savedRobot(saved.id);
    });
  }

  function assign(session: SessionSummary, pending?: string) {
    setTarget('');
    show({ type: 'assign', session, pending });
  }

  function changeBinding(command: Extract<ControlRequest, { command: 'bind' | 'unbind' }>) {
    void run(
      command.command,
      async () => {
        try {
          await call(command);
        } finally {
          await refresh();
          void refreshSessions();
        }
        show();
      },
      command.command === 'bind' ? '会话绑定已保存' : '会话已解绑',
    );
  }

  if (!csrf)
    return (
      <main className="compact">
        <h1>SessionToBot</h1>
        <p role="status">
          {csrf === null ? '正在连接本机管理后台…' : '请从系统托盘选择「打开管理后台」。'}
        </p>
      </main>
    );

  const feedback = notice && (
    <p
      className="notice"
      data-kind={notice.kind}
      role={notice.kind === 'error' ? 'alert' : 'status'}
    >
      {notice.text}
    </p>
  );
  const readError = sessionError && (
    <p className="inline-error" role="alert">
      {sessionError}
      <button className="text-button" onClick={() => void refreshSessions(true)}>
        重试
      </button>
    </p>
  );
  const list = (
    <>
      {
        <Search
          label={tab === 'robots' ? '搜索机器人' : '搜索会话'}
          value={queries[tab] ?? ''}
          change={value => setQueries(previous => ({ ...previous, [tab]: value }))}
        />
      }
      <div
        className="entries"
        key={tab}
        ref={directory}
        onScroll={event => {
          if (event.currentTarget.clientHeight)
            positions.current[tab] = event.currentTarget.scrollTop;
        }}
      >
        {tab === 'robots' && (
          <RobotList
            repeatedNames={repeatedNames}
            robots={status?.robots}
            channels={channels}
            statusError={statusError}
            query={query}
            robotId={robotId}
            byRobot={byRobot}
            title={title}
            edit={edit}
            select={id => navigate('robots', id)}
          />
        )}
        {tab !== 'robots' && (
          <>
            {readError}
            {workspace ? (
              <SessionList
                sessions={sessions}
                owners={owners}
                selected={sessionId}
                query={query}
                select={id => navigate(tab, id)}
              />
            ) : (
              !sessionError && <p className="empty">正在读取会话…</p>
            )}
          </>
        )}
      </div>
    </>
  );
  const changed = panel?.type === 'unbind' && binding?.id !== panel.binding.id;
  const blocked =
    !status ||
    !!statusError ||
    !!sessionError ||
    !session ||
    (panel?.type === 'assign' &&
      (panel.session.sessionId !== sessionId || panel.session.cwd !== session.cwd)) ||
    owners.has(sessionId) ||
    session.availability === 'busy' ||
    session.availability === 'unavailable';
  const chosen = robots.find(item => item.id === target);
  const invalidRobot = !!target && (!chosen || !setup(chosen.channelId) || byRobot.has(target));
  const cancel = (
    <button
      className="secondary"
      type="button"
      disabled={!!busy}
      data-initial-focus={panel?.type === 'unbind' || panel?.type === 'bridge' ? '' : undefined}
      onClick={closePanel}
    >
      取消
    </button>
  );
  const targetBlocked =
    !!preferred && (blocked || session?.cwd !== preferred.cwd || preferred.sessionId !== sessionId);
  const manualForm = panel?.type === 'form' && !weixin && (
    <form onSubmit={submitRobot}>
      <p className="muted">
        {robot.id
          ? '请重新填写应用凭据，并测试连接。'
          : formChannel === 'feishu'
            ? '请填写飞书自建应用的凭据。'
            : '请先在钉钉开放平台启用机器人与 Stream 模式。'}
      </p>
      <label>
        机器人名称
        <input
          data-initial-focus={robot.id ? '' : undefined}
          value={robot.name}
          maxLength={80}
          required
          disabled={!!busy}
          onChange={event => updateRobot('name', event.target.value)}
        />
      </label>
      <label>
        {appLabel}
        <input
          autoComplete="off"
          required
          disabled={!!busy}
          value={robot.appKey}
          onChange={event => updateRobot('appKey', event.target.value)}
        />
      </label>
      <label>
        App Secret
        <input
          type="password"
          autoComplete="new-password"
          required
          disabled={!!busy}
          value={robot.appSecret}
          onChange={event => updateRobot('appSecret', event.target.value)}
        />
      </label>
      <div className="actions">
        {robot.id && cancel}
        <button
          type="button"
          className="secondary"
          disabled={!!busy || !robot.name.trim() || !robot.appKey.trim() || !robot.appSecret.trim()}
          onClick={() =>
            void run(
              'test',
              async () => {
                setTestedRobot(undefined);
                await call({ command: 'testRobot', robot });
                setTestedRobot(robot);
              },
              `${formName}连接测试通过`,
            )
          }
        >
          {busy === 'test' ? '正在连接…' : '测试连接'}
        </button>
        <button
          disabled={
            !!busy || testedRobot !== robot || targetBlocked || savingReceipt || retryReceipt
          }
        >
          {busy === 'save' ? '正在保存…' : preferred ? '保存并绑定' : '保存机器人'}
        </button>
      </div>
    </form>
  );
  const modalTitles = {
    bridge: '桥接服务',
    form:
      robot.id && weixin
        ? '重新授权微信机器人'
        : robot.id
          ? `编辑${formName}机器人`
          : retryReceipt
            ? `确认${formName}授权`
            : `创建${formName}机器人`,
    assign: '绑定机器人',
    unbind: '解除绑定？',
  };

  return (
    <main className="workspace">
      <nav className="agents" aria-label="机器人与 Agent">
        <button aria-current={tab === 'robots'} onClick={() => navigate('robots')}>
          <Icon name="bot" />
          机器人
        </button>
        {caps.agents.map(p => (
          <button
            key={p.id}
            aria-label={p.name}
            aria-current={tab === p.id}
            onClick={() => navigate(p.id)}
          >
            {['codex', 'claude'].includes(p.id) && (
              <img src={p.id === 'claude' ? claudeIcon.src : codexIcon.src} alt="" />
            )}
            {p.id === 'claude' ? 'Claude' : p.name}
          </button>
        ))}
      </nav>
      <aside className="directory">
        <div className="spread">
          <h2>{headings[tab] ?? tab + ' 会话'}</h2>
          {tab !== 'robots' && (
            <button
              className="text-button"
              aria-label="刷新会话"
              onClick={() => void refreshSessions(true)}
            >
              刷新
            </button>
          )}
        </div>
        {list}
      </aside>
      <header className="bar">
        <button className="text-button" onClick={() => show({ type: 'bridge' })}>
          <span className="status" data-state={status?.state}>
            桥接{status ? stateLabel[status.state] : '读取中'}
          </span>
          <Icon name="chevron-down" />
        </button>
      </header>
      <article className="work" key={tab + (tab === 'robots' ? robotId : sessionId)}>
        <div className="paper">
          {statusError && (
            <p role="alert" className="inline-error">
              {statusError}
              <button className="text-button" onClick={() => void refresh()}>
                重试
              </button>
            </p>
          )}
          {tab === 'robots' &&
            (selected ? (
              <>
                <RobotDetail
                  selected={selected}
                  retryName={() =>
                    void run('retryRobotName', async () => {
                      await call({ command: 'retryRobotName', robotId: selected.id });
                      await refresh();
                    })
                  }
                  appId={identity?.robotId === selected.id ? identity.appId : undefined}
                  binding={binding}
                  session={boundId ? byId.get(boundId) : undefined}
                  editable={!!setup(selected.channelId)}
                  edit={item => edit(item.channelId ?? 'dingtalk', undefined, item)}
                  open={id => navigate(platform, id)}
                  unbind={link => show({ type: 'unbind', robot: selected, binding: link })}
                />
                {readError}
              </>
            ) : (
              <div className="empty-view">
                <h1>
                  {!status
                    ? '正在读取机器人…'
                    : robots.length
                      ? '请重新选择机器人'
                      : '还未添加机器人'}
                </h1>
                {status && !robots.length && (
                  <div className="session-channels">
                    <CreateButtons channels={channels} create={edit} disabled={!!statusError} />
                  </div>
                )}
              </div>
            ))}
          {tab !== 'robots' &&
            (session ? (
              <SessionDetail
                key={
                  bindings.find(
                    link => link.session.agent === platform && link.session.sessionId === sessionId,
                  )?.id ?? sessionId
                }
                session={session}
                call={call}
                onManualSetup={pending => assign(session, pending)}
                onCreate={channel => edit(channel, session)}
                fromList={fromList}
                blocked={blocked}
                onRobot={id => navigate('robots', id)}
              />
            ) : (
              <div className="empty-view">
                {readError ||
                  (!workspace
                    ? '正在读取会话…'
                    : sessionId
                      ? '所选会话已不存在，请重新选择。'
                      : sessions.length
                        ? '请从中栏选择会话'
                        : '暂无可选会话。')}
              </div>
            ))}
          {!panel && feedback}
        </div>
      </article>
      {panel && (
        <Modal
          key={panel.type}
          title={modalTitles[panel.type]}
          close={closePanel}
          busy={!!busy || savingReceipt}
        >
          {panel.type === 'bridge' && (
            <>
              <p>启动或停止桥接会影响全部机器人。绑定关系会保留。</p>
              {status?.lastDelivery && (
                <p className="muted">
                  最近处理 {deliveryLabel[status.lastDelivery.status] ?? status.lastDelivery.status}
                  {'　'}
                  {new Date(status.lastDelivery.updatedAt).toLocaleString('zh-CN')}
                </p>
              )}
              <div className="actions">
                {cancel}
                {(['start', 'stop'] as const).map(action => {
                  const label =
                    action === 'start'
                      ? bridgeStartLabel(status)
                      : status?.state === 'running' || status?.state === 'error'
                        ? '停止桥接'
                        : undefined;
                  if (!label) return null;
                  return (
                    <button
                      key={action}
                      disabled={!!busy}
                      onClick={() =>
                        void run(action, async () => {
                          await call({ command: action });
                          await refresh();
                          show();
                        })
                      }
                    >
                      {busy === action ? '处理中…' : label}
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {panel.type === 'form' &&
            (robot.id && !weixin ? (
              manualForm
            ) : (
              <>
                {preferred ? (
                  <>
                    <p>
                      {retryReceipt ? '待确认绑定到' : '创建后自动绑定到'}「
                      {sessionTitle(preferred)}」
                    </p>
                    <small>
                      {preferred.cwd} · {preferred.sessionId}
                    </small>
                    <p className="muted">{permissions(preferred.agent, formChannel)}</p>
                  </>
                ) : robot.id && weixin ? (
                  <p>请使用「{robot.name}」的原微信账号扫码。确认更新后，绑定和历史保持不变。</p>
                ) : retryReceipt && registration.update ? (
                  <p>更新密钥后，机器人名称和会话绑定保持不变。</p>
                ) : (
                  <p>创建后仅保存机器人，可稍后绑定会话。</p>
                )}
                {targetBlocked && !savingReceipt && (
                  <p role="alert" className="inline-error">
                    会话已绑定、目录已变更或当前不可用，请重新核对。
                  </p>
                )}
                {formChannel === 'feishu' && <p className="muted">{feishuSetup}</p>}
                {setup(formChannel) === 'qr' ? (
                  <>
                    <section className="registration-qr" aria-label={`${formName}授权`}>
                      {busy === 'qr' ? (
                        <p role="status">正在获取{formName}授权…</p>
                      ) : savingReceipt ? (
                        <p role="status">{weixin ? '授权' : '创建'}已确认，正在保存…</p>
                      ) : registration?.state === 'pending' && !invitation?.qrCode ? (
                        <p role="status">正在读取已有授权…</p>
                      ) : registration?.state === 'pending' &&
                        invitation &&
                        registration.diagnostic?.state === 'pin_required' ? (
                        <form
                          key={invitation.id}
                          onSubmit={event => {
                            event.preventDefault();
                            const form = event.currentTarget;
                            const pin = String(new FormData(form).get('pin'));
                            form.reset();
                            void run('pin', async () => {
                              await call({
                                command: 'submitProvisioningPin',
                                id: invitation.id,
                                pin,
                              });
                              setRegistration({ state: 'pending' });
                            });
                          }}
                        >
                          <label>
                            输入手机{formName}显示的验证码
                            <input
                              name="pin"
                              type="password"
                              inputMode="numeric"
                              autoComplete="off"
                              pattern="[0-9]{1,12}"
                              maxLength={12}
                              required
                              disabled={!!busy}
                            />
                          </label>
                          <button disabled={!!busy}>提交验证码</button>
                        </form>
                      ) : registration?.state === 'pending' && invitation?.qrCode ? (
                        <>
                          <img
                            src={invitation.qrCode}
                            alt={weixin ? '微信授权二维码' : `${formName}扫码创建机器人的二维码`}
                            width={220}
                            height={220}
                          />
                          {weixin ? (
                            <p role="status">请用本人微信扫码，在手机上确认授权。</p>
                          ) : (
                            <p role="status">
                              等待手机{formName} APP 扫码，在{formName}
                              中确认创建后，这里会自动更新。
                            </p>
                          )}
                          {!weixin && (
                            <a
                              href={invitation.verificationUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              打开{formName}授权页
                            </a>
                          )}
                        </>
                      ) : (
                        <>
                          {registration?.state === 'expired' && <p>二维码已过期，请重新获取。</p>}
                          {registration?.state === 'cancelled' && <p>扫码已取消。</p>}
                          {registration?.state === 'failed' && (
                            <p className="inline-error" role="alert">
                              {registration.message}
                            </p>
                          )}
                          {retryReceipt && (
                            <>
                              {registration.update && <strong>{registration.update.name}</strong>}
                              <small>
                                {weixin ? '身份指纹' : 'AppID'} · {registration.appKey}
                              </small>
                              {preferred && (
                                <>
                                  <small>原目录 · {registration.originalCwd ?? '未记录'}</small>
                                  <strong>目标目录 · {preferred.cwd}</strong>
                                </>
                              )}
                            </>
                          )}
                          <button
                            disabled={!!busy || targetBlocked}
                            onClick={
                              retryReceipt
                                ? retryRegistration
                                : () => startRegistration(formChannel, preferred, robot.id)
                            }
                          >
                            {!retryReceipt
                              ? `获取${formName}二维码`
                              : registration.update
                                ? preferred
                                  ? '确认更新密钥并绑定'
                                  : '确认更新密钥'
                                : preferred
                                  ? '确认绑定到此目录'
                                  : '重试保存'}
                          </button>
                          {retryReceipt && preferred && (
                            <button
                              className="text-button"
                              disabled={!!busy}
                              onClick={() =>
                                void run('discard', async () => {
                                  if (await cancelRegistration(true)) show();
                                })
                              }
                            >
                              放弃本次授权
                            </button>
                          )}
                        </>
                      )}
                    </section>
                    {!weixin && (
                      <details
                        hidden={retryReceipt}
                        onToggle={event => {
                          if (event.currentTarget.open)
                            event.currentTarget.scrollIntoView({ block: 'nearest' });
                        }}
                      >
                        <summary>手动填写 {appLabel}</summary>
                        {manualForm}
                      </details>
                    )}
                  </>
                ) : (
                  manualForm
                )}
                {!savingReceipt && <div className="actions">{cancel}</div>}
              </>
            ))}
          {panel.type === 'assign' && (
            <>
              <strong>{sessionTitle(panel.session)}</strong>
              <p>
                {permissions(
                  panel.session.agent,
                  chosen ? chosen.channelId : channels.length === 1 ? channels[0].id : '机器人平台',
                )}
              </p>
              <p className="muted">
                {panel.session.cwd} · {panel.session.sessionId}
              </p>
              <fieldset className="options" disabled={!!busy || blocked} aria-label="机器人">
                {robots.map(item => {
                  const link = byRobot.get(item.id);
                  return (
                    <label className="option" key={item.id}>
                      <input
                        type="radio"
                        name="robot"
                        disabled={!!link || !setup(item.channelId)}
                        checked={target === item.id && !link}
                        onChange={() => setTarget(item.id)}
                      />
                      <span>
                        {item.name}
                        {repeatedNames.has(item.name) && <small>{item.id}</small>}
                        <small>
                          {channelName(item.channelId)} ·{' '}
                          {link
                            ? '已绑定 / ' + title(link.session.sessionId, link.session.agent)
                            : '未绑定'}
                        </small>
                      </span>
                    </label>
                  );
                })}
              </fieldset>
              {!robots.some(item => setup(item.channelId) && !byRobot.has(item.id)) && (
                <p className="muted">暂无空闲机器人</p>
              )}
              <CreateButtons
                channels={channels}
                pending={panel.pending}
                disabled={!!busy || blocked}
                compact
                create={channel => edit(channel, panel.session)}
              />
              {panel.pending && (
                <small>
                  已有{channelName(panel.pending)}授权申请。更换渠道前请先取消或放弃本次授权。
                </small>
              )}
              {!busy && blocked && (
                <p role="alert" className="inline-error">
                  会话已绑定、目录已变更或当前不可用，请关闭后重新核对。
                </p>
              )}
              {!busy && invalidRobot && (
                <p role="alert" className="inline-error">
                  所选机器人已被占用或移除，请重新选择。
                </p>
              )}
              <div className="actions">
                {cancel}
                <button
                  disabled={!!busy || blocked || !target || invalidRobot}
                  onClick={() =>
                    changeBinding({
                      command: 'bind',
                      binding: {
                        robotId: target,
                        expectedCwd: panel.session.cwd,
                        session: { agent: panel.session.agent, sessionId: panel.session.sessionId },
                      },
                    })
                  }
                >
                  {busy === 'bind' ? '正在绑定…' : '确认绑定'}
                </button>
              </div>
            </>
          )}
          {panel.type === 'unbind' && (
            <>
              <p>
                <strong>{panel.robot.name}</strong> /{' '}
                {title(panel.binding.session.sessionId, panel.binding.session.agent)}
              </p>
              <small>{panel.binding.session.sessionId}</small>
              <p>解绑后，该机器人的消息将停止转入此会话。</p>
              <div className="actions">
                {cancel}
                <button
                  className="danger"
                  disabled={!!busy || changed}
                  onClick={() =>
                    changeBinding({
                      command: 'unbind',
                      robotId: panel.robot.id,
                      bindingId: panel.binding.id,
                    })
                  }
                >
                  {busy === 'unbind' ? '正在解绑…' : '确认解绑'}
                </button>
              </div>
            </>
          )}
          {changed && !busy && (
            <p className="inline-error" role="alert">
              绑定已变更，请关闭后重新核对。
            </p>
          )}
          {statusError && (
            <p className="inline-error" role="alert">
              {statusError}
            </p>
          )}
          {feedback}
        </Modal>
      )}
    </main>
  );
}
