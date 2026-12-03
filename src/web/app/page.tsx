'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  BridgeStatus,
  SessionBinding,
  SessionSummary,
  WorkspaceSessions,
} from '../../core/contracts.ts';
import type { ControlRequest, RobotInput } from '../../core/control-protocol.ts';
import codexIcon from './robot-codex.png';
import { RobotDetail, RobotList } from './robot-workspace';
import SessionDetail from './session-workspace';
import { SessionList, sessionTitle } from './session-list';
import { duplicates, Modal, Search } from './workspace-ui';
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

type Tab = 'robots' | 'codex' | 'claude';
type Robot = BridgeStatus['robots'][number];
type Panel =
  | { type: 'bridge' }
  | { type: 'form'; preferred?: SessionSummary }
  | { type: 'assign'; session: SessionSummary }
  | { type: 'unbind'; robot: Robot; binding: SessionBinding };

const headings = { robots: '机器人列表', codex: 'Codex 会话', claude: 'Claude Code 会话' };
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : '本机管理操作失败';

export default function Page() {
  const [csrf, setCsrf] = useState<string | null>(null);
  const [status, setStatus] = useState<BridgeStatus>();
  const [bindings, setBindings] = useState<SessionBinding[]>([]);
  const [workspace, setWorkspace] = useState<WorkspaceSessions>();
  const [statusError, setStatusError] = useState('');
  const [sessionError, setSessionError] = useState('');
  const [tab, setTab] = useState<Tab>('robots');
  const [queries, setQueries] = useState({ robots: '', codex: '', claude: '' });
  const [robotId, setRobotId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [panel, setPanel] = useState<Panel>();
  const [robot, setRobot] = useState<RobotInput>(emptyRobot);
  const [testedRobot, setTestedRobot] = useState<RobotInput>();
  const [target, setTarget] = useState('');
  const [fromList, setFromList] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string }>();
  const statusVersion = useRef(0);
  const sessionVersion = useRef(0);
  const positions = useRef({ robots: 0, codex: 0, claude: 0 });
  const locate = useRef(false);
  const directory = useRef<HTMLDivElement>(null);
  const robots = status?.robots ?? [];
  const byRobot = new Map(bindings.map(binding => [binding.robotId, binding]));
  const names = new Map(robots.map(item => [item.id, item.name]));
  const owners = new Map(
    bindings.map(binding => [
      binding.session.sessionId,
      names.get(binding.robotId) ?? binding.robotId,
    ]),
  );
  const sessions = workspace?.items ?? [];
  const byId = new Map(sessions.map(item => [item.sessionId, item]));
  const title = (id: string) => (byId.has(id) ? sessionTitle(byId.get(id)!) : id);
  const selected = robots.find(item => item.id === robotId);
  const binding = byRobot.get(robotId);
  const boundId = binding?.session.sessionId;
  const session = byId.get(sessionId);
  const query = queries[tab].trim().toLowerCase();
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

  const refreshSessions = useCallback(
    async (force = false) => {
      const version = ++sessionVersion.current;
      try {
        const next = await call<WorkspaceSessions>({
          command: 'listWorkspaceSessions',
          agent: 'codex',
          refresh: force,
        });
        if (version !== sessionVersion.current) return;
        setWorkspace(next);
        setSessionError(
          next.unavailable ? 'Codex 会话暂不可用，请启动 ChatGPT Desktop 并打开 Codex 会话。' : '',
        );
      } catch (error) {
        if (version === sessionVersion.current) setSessionError(errorMessage(error));
      }
    },
    [call],
  );

  useEffect(() => {
    if (!csrf) return;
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
    const stopStatus = poll(refresh, 3000);
    const stopSessions = poll(refreshSessions, 8000);
    return () => {
      stopStatus();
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
      setRobot(emptyRobot);
      setTestedRobot(undefined);
    }
    setPanel(next);
  }

  function navigate(next: Tab, id?: string) {
    if (id) {
      const name = next === 'robots' ? names.get(id) : title(id);
      if (next !== tab && !name?.toLowerCase().includes(queries[next].trim().toLowerCase())) {
        setQueries(previous => ({ ...previous, [next]: '' }));
      }
      if (next === 'robots') setRobotId(id);
      else {
        setSessionId(id);
        setFromList(tab === 'codex');
      }
      locate.current = true;
    }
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

  function edit(item?: Robot) {
    show({ type: 'form', preferred: panel?.type === 'assign' ? panel.session : undefined });
    setRobot(item ? { ...emptyRobot, id: item.id, name: item.name } : emptyRobot);
  }

  function updateRobot(field: keyof RobotInput, value: string) {
    setNotice(undefined);
    setTestedRobot(undefined);
    setRobot(previous => ({ ...previous, [field]: value }));
  }

  function submitRobot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (testedRobot !== robot) return;
    void run(
      'save',
      async () => {
        const saved = await call<Pick<Robot, 'id' | 'name'>>({ command: 'saveRobot', robot });
        await refresh();
        if (panel?.type === 'form' && panel.preferred) assign(panel.preferred, saved.id);
        else navigate('robots', saved.id);
        setQueries(previous => ({ ...previous, robots: '' }));
      },
      '机器人已保存',
    );
  }

  function assign(session: SessionSummary, selectedRobot = '') {
    setTarget(selectedRobot);
    show({ type: 'assign', session });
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
        <h1>Session to Bot</h1>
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
      {tab !== 'claude' && (
        <Search
          label={tab === 'robots' ? '搜索机器人' : '搜索会话'}
          value={queries[tab]}
          change={value => setQueries(previous => ({ ...previous, [tab]: value }))}
        />
      )}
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
            statusError={statusError}
            query={query}
            robotId={robotId}
            byRobot={byRobot}
            title={title}
            edit={edit}
            select={id => navigate('robots', id)}
          />
        )}
        {tab === 'codex' && (
          <>
            {readError}
            {workspace ? (
              <SessionList
                sessions={sessions}
                owners={owners}
                selected={sessionId}
                query={query}
                select={id => navigate('codex', id)}
              />
            ) : (
              !sessionError && <p className="empty">正在读取会话…</p>
            )}
          </>
        )}
        {tab === 'claude' && <p className="empty">尚未接入</p>}
      </div>
    </>
  );
  const changed = panel?.type === 'unbind' && binding?.id !== panel.binding.id;
  const blocked =
    !!statusError ||
    !!sessionError ||
    !session ||
    (panel?.type === 'assign' &&
      (panel.session.sessionId !== sessionId || panel.session.cwd !== session.cwd)) ||
    owners.has(sessionId) ||
    session.availability === 'busy' ||
    session.availability === 'unavailable';
  const invalidRobot = !!target && (!names.has(target) || byRobot.has(target));
  const cancel = (
    <button
      className="secondary"
      type="button"
      disabled={!!busy}
      data-initial-focus={panel?.type === 'unbind' || panel?.type === 'bridge' ? '' : undefined}
      onClick={() => show()}
    >
      取消
    </button>
  );
  const modalTitles = {
    bridge: '桥接服务',
    form: robot.id ? '编辑机器人' : '添加钉钉机器人',
    assign: '绑定钉钉机器人',
    unbind: '解除绑定？',
  };

  return (
    <main className="workspace">
      <nav className="agents" aria-label="机器人与 Agent">
        <button aria-current={tab === 'robots'} onClick={() => navigate('robots')}>
          <Icon name="bot" />
          机器人
        </button>
        <button aria-current={tab === 'codex'} onClick={() => navigate('codex')}>
          <img src={codexIcon.src} alt="" />
          Codex
        </button>
        <button
          aria-current={tab === 'claude'}
          onClick={() => navigate('claude')}
          aria-label="Claude Code，尚未接入"
        >
          <img src={claudeIcon.src} alt="" />
          Claude
        </button>
      </nav>
      <aside className="directory">
        <div className="spread">
          <h2>{headings[tab]}</h2>
          {tab === 'codex' && (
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
                  binding={binding}
                  session={boundId ? byId.get(boundId) : undefined}
                  edit={edit}
                  open={id => navigate('codex', id)}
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
                {status && !robots.length && <button onClick={() => edit()}>添加钉钉机器人</button>}
              </div>
            ))}
          {tab === 'codex' &&
            (session ? (
              <SessionDetail
                key={bindings.find(link => link.session.sessionId === sessionId)?.id ?? ''}
                session={session}
                call={call}
                onManualSetup={() => assign(session)}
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
          {tab === 'claude' && (
            <div className="empty-view">
              <img src={claudeIcon.src} alt="" />
              <h1>Claude Code 尚未接入</h1>
              <button className="secondary" onClick={() => navigate('codex')}>
                返回 Codex
              </button>
            </div>
          )}
          {!panel && feedback}
        </div>
      </article>
      {panel && (
        <Modal key={panel.type} title={modalTitles[panel.type]} close={() => show()} busy={!!busy}>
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
                  if (
                    status?.state !== 'error' &&
                    status?.state !== (action === 'start' ? 'stopped' : 'running')
                  )
                    return null;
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
                      {busy === action ? '处理中…' : action === 'start' ? '启动桥接' : '停止桥接'}
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {panel.type === 'form' && (
            <form onSubmit={submitRobot}>
              <p className="muted">
                {robot.id
                  ? '请重新填写应用凭据，并测试连接。'
                  : '请先在钉钉开放平台启用机器人与 Stream 模式。'}
              </p>
              <label>
                机器人名称
                <input
                  data-initial-focus
                  value={robot.name}
                  maxLength={80}
                  required
                  disabled={!!busy}
                  onChange={event => updateRobot('name', event.target.value)}
                />
              </label>
              <label>
                App Key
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
                {cancel}
                <button
                  type="button"
                  className="secondary"
                  disabled={
                    !!busy || !robot.name.trim() || !robot.appKey.trim() || !robot.appSecret.trim()
                  }
                  onClick={() =>
                    void run(
                      'test',
                      async () => {
                        setTestedRobot(undefined);
                        await call({ command: 'testRobot', robot });
                        setTestedRobot(robot);
                      },
                      '钉钉连接测试通过',
                    )
                  }
                >
                  {busy === 'test' ? '正在连接…' : '测试连接'}
                </button>
                <button disabled={!!busy || testedRobot !== robot}>
                  {busy === 'save' ? '正在保存…' : '保存机器人'}
                </button>
              </div>
            </form>
          )}
          {panel.type === 'assign' && (
            <>
              <strong>{sessionTitle(panel.session)}</strong>
              <p>钉钉可用范围内的成员将共享原会话，任务按 Desktop 当前权限执行，包括完全访问。</p>
              <p className="muted">
                {panel.session.cwd} · {panel.session.sessionId}
              </p>
              <fieldset className="options" disabled={!!busy || blocked} aria-label="钉钉机器人">
                {robots.map(item => {
                  const link = byRobot.get(item.id);
                  return (
                    <label className="option" key={item.id}>
                      <input
                        type="radio"
                        name="robot"
                        disabled={!!link}
                        checked={target === item.id && !link}
                        onChange={() => setTarget(item.id)}
                      />
                      <span>
                        {item.name}
                        {repeatedNames.has(item.name) && <small>{item.id}</small>}
                        <small>
                          {link ? '已绑定 / ' + title(link.session.sessionId) : '未绑定'}
                        </small>
                      </span>
                    </label>
                  );
                })}
              </fieldset>
              {!robots.some(item => !byRobot.has(item.id)) && (
                <p className="muted">暂无空闲机器人</p>
              )}
              <button className="text-button" disabled={!!busy || blocked} onClick={() => edit()}>
                <Icon name="plus" />
                添加钉钉机器人
              </button>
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
                <strong>{panel.robot.name}</strong> / {title(panel.binding.session.sessionId)}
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
