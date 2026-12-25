import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogContent,
  DialogDescription,
  Button,
  TooltipProvider,
  Toaster,
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Kbd,
  Spinner,
  Separator,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  Alert,
  AlertDescription,
} from './components/ui/new-york';
import { Bot, ChevronDown, RefreshCw, PanelLeft, Power } from 'lucide-react';
import { toast } from 'sonner';
import { Logo, Hint, Status } from './controls';
import { SetupDialog, UnbindDialog } from './dialogs';
import { History } from './history';
import { BindDialog } from './bind';
import type { Data } from '../../core/commands';
import { call, login } from './requests';
import { Directory, type Entry } from './directory';
import { RobotView, SessionView, type Panel } from './details';
import { projectLabels } from './projects';
import './style.css';
type Robot = Data<'channel.robot.show'>;
type Session = Data<'agents.session.show'>;
type SessionRead = { items?: Session[]; error?: string };
async function snapshot() {
  const [status, channels, agents, robots, bindings] = await Promise.all([
    call({ command: 'status' }),
    call({ command: 'channel.list' }),
    call({ command: 'agents.list' }),
    call({ command: 'channel.robot.list' }),
    call({ command: 'channel.binding.list' }),
  ]);
  return { status, channels, agents, robots, bindings };
}
function App() {
  const [data, setData] = useState<Awaited<ReturnType<typeof snapshot>>>();
  const [lists, setLists] = useState<Record<string, SessionRead>>({});
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState('robot');
  const [selection, select] = useState<Record<string, string>>({});
  const [picked, pick] = useState<Record<string, boolean>>({});
  const [dialog, setDialog] = useState<Panel>();
  const opener = useRef<HTMLElement | null>(null);
  const main = useRef<HTMLElement>(null);
  const focusResult = useRef(false);
  const positions = useRef(new Map<string, number>());
  const [queries, search] = useState<Record<string, string>>({});
  const isRobot = tab === 'robot';
  const { robots = [], channels = [], agents = [], bindings = [] } = data ?? {};
  const running = !!data?.status.running;
  const selectedRobot = robots.find(r => r.id === selection.robot);
  const robotRemoved = !!selection.robot && !selectedRobot;
  const binding = bindings.find(b =>
    isRobot ? b.robotId === selectedRobot?.id : b.agent === tab && b.sessionId === selection[tab],
  );
  const robot = isRobot ? selectedRobot : robots.find(r => r.id === binding?.robotId);
  const agent = isRobot ? (binding?.agent ?? '') : tab;
  const agentDescription = agents.find(a => a.id === agent);
  const agentName = agentDescription?.name ?? agent;
  const sessionRead = lists[agent];
  const sessions = sessionRead?.items ?? [];
  const listError = sessionRead?.error;
  const showDirectory = isRobot || !!sessionRead?.items;
  const session =
    sessions.find(s => s.id === (isRobot ? binding?.sessionId : selection[tab])) ??
    (binding
      ? { id: binding.sessionId, name: binding.sessionId, availability: 'unavailable' }
      : undefined);
  const platform = channels.find(c => c.id === robot?.channelId);
  const executionHint = agentDescription?.executionHint;
  const canBindSession = session && !['busy', 'unavailable'].includes(session.availability ?? '');
  const view = {
    executionHint: executionHint && (canBindSession ? '可先绑定。' : '') + executionHint,
    platform,
    robot,
    session,
    running,
    agent,
    agentName,
    channelName: platform?.name ?? robot?.channelId ?? '',
    binding,
  };
  const version = useRef(0);
  async function refresh() {
    const v = ++version.current;
    const next = await snapshot();
    if (v === version.current) {
      setData(next);
      const first = next.robots[0];
      if (first) select(old => (old.robot ? old : { ...old, robot: first.id }));
      setDialog(current => {
        const target = current && 'robot' in current ? current.robot : undefined;
        return target && !next.robots.some(r => r.id === target.id) ? undefined : current;
      });
      fail('');
    }
    return next;
  }
  useEffect(() => {
    const read = () => void refresh().catch(e => fail(e.message));
    read();
    const timer = setInterval(read, 6000);
    return () => clearInterval(timer);
  }, []);
  const [revision, requestSessions] = useState(0);
  useEffect(() => {
    if (!agent) {
      setRefreshing(false);
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const items = await call({ command: 'agents.session.list', data: { agent } });
        if (active) {
          setLists(old => ({ ...old, [agent]: { items } }));
        }
      } catch (e) {
        if (active)
          setLists(old => ({
            ...old,
            [agent]: { ...old[agent], error: (e as Error).message },
          }));
      } finally {
        if (active) {
          setRefreshing(false);
          timer = setTimeout(load, 20000);
        }
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [agent, revision]);
  function refreshSessions() {
    setRefreshing(true);
    requestSessions(v => v + 1);
  }
  async function run(action: () => Promise<unknown>, message: string) {
    if (busy) return;
    wait(true);
    try {
      await action();
      toast.success(message);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      await refresh().catch(e => fail(e.message));
      wait(false);
    }
  }
  const peers = new Map(
    bindings.map(b => [
      b.robotId,
      lists[b.agent]?.items?.find(s => s.id === b.sessionId)?.name ?? b.sessionId,
    ]),
  );
  const groups = isRobot
    ? new Map<string, string>()
    : projectLabels(sessions.map(s => s.cwd ?? ''));
  const items: Entry[] = [];
  if (isRobot) {
    channels.forEach(c => groups.set(c.id, c.name));
    for (const r of robots) {
      if (!groups.has(r.channelId)) groups.set(r.channelId, r.channelId + '（未启用）');
      items.push({ id: r.id, name: r.name, group: r.channelId, peer: peers.get(r.id) });
    }
  } else {
    for (const s of sessions) {
      const path = s.cwd ?? '';
      const link = bindings.find(b => b.agent === tab && b.sessionId === s.id);
      items.push({
        id: s.id,
        name: s.name,
        group: path,
        peer: robots.find(r => r.id === link?.robotId)?.name ?? link?.robotId,
      });
    }
    for (const b of bindings.filter(
      b => b.agent === tab && !sessions.some(s => s.id === b.sessionId),
    )) {
      groups.set('', '无项目目录');
      items.push({
        id: b.sessionId,
        name: b.sessionId,
        group: '',
        peer: robots.find(r => r.id === b.robotId)?.name ?? b.robotId,
      });
    }
  }
  function show(panel: Panel) {
    toast.dismiss();
    if (!dialog) {
      const el = document.activeElement;
      opener.current = el?.closest('[role=menuitem]')
        ? document.querySelector<HTMLElement>(
            panel.type === 'archive' ? '[aria-label="更多操作"]' : '[aria-label="添加机器人"]',
          )
        : el instanceof HTMLElement
          ? el
          : null;
    }
    setDialog(panel);
  }
  function open(id: string, editing = false) {
    const platform = channels.find(c => c.id === id);
    if (platform && (!editing || (robot && !platform.editDisabledReason)))
      show({
        type: 'setup',
        platform,
        robot: editing ? robot : undefined,
        agent,
        session: isRobot ? undefined : session,
      });
  }
  function close() {
    setDialog(undefined);
  }
  function navigate(next: string, id?: string, direct = false) {
    toast.dismiss();
    if (direct) focusResult.current = true;
    setTab(next);
    if (!id) return;
    select(prev => ({ ...prev, [next]: id }));
    if (next !== 'robot') pick(prev => ({ ...prev, [next]: !direct }));
    const target =
      next === 'robot' ? robots.find(r => r.id === id) : lists[next]?.items?.find(s => s.id === id);
    const q = queries[next]?.trim().toLowerCase();
    if (
      q &&
      (!target ||
        ![target.name, id, 'cwd' in target ? target.cwd : undefined].some(v =>
          v?.toLowerCase().includes(q),
        ))
    )
      search(old => ({ ...old, [next]: '' }));
  }
  useLayoutEffect(() => {
    if (dialog) return;
    if (focusResult.current) {
      focusResult.current = false;
      opener.current = null;
      const heading = main.current?.querySelector('h1') ?? main.current;
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: 'nearest' });
    } else if (opener.current) {
      const el = opener.current;
      opener.current = null;
      requestAnimationFrame(() => {
        if (el.isConnected) el.focus({ preventScroll: true });
      });
    }
  }, [tab, selection, dialog]);
  function done(message: string) {
    focusResult.current = true;
    close();
    toast.success(message);
    void refresh().catch(e => fail(e.message));
  }
  async function bind(target: Session, owner: string, robotId: string) {
    const confirmed = await call({
      command: 'channel.bind',
      data: { agent: owner, sessionId: target.id, robotId, expectedCwd: target.cwd ?? '' },
    });
    setData(
      old =>
        old && {
          ...old,
          bindings: [
            ...old.bindings.filter(
              b => b.robotId !== robotId && !(b.agent === owner && b.sessionId === target.id),
            ),
            confirmed,
          ],
        },
    );
    done('会话绑定已保存');
  }
  async function saved(value: Robot) {
    if (dialog?.type !== 'setup') return;
    setData(
      old =>
        old && {
          ...old,
          robots: old.robots.some(r => r.id === value.id)
            ? old.robots.map(r => (r.id === value.id ? value : r))
            : [...old.robots, value],
        },
    );
    if (dialog.session) {
      try {
        await bind(dialog.session, dialog.agent, value.id);
      } catch (e) {
        void refresh().catch(e => fail(e.message));
        show({
          type: 'bind',
          session: dialog.session,
          agent: dialog.agent,
          chosen: value.id,
          error: '机器人已保存，未能确认绑定。' + (e as Error).message,
        });
      }
      return;
    }
    navigate('robot', value.id, true);
    done('机器人已保存');
  }
  const [directoryOpen, setDirectoryOpen] = useState(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const toggleLabel = directoryOpen ? '收起目录' : '展开目录';
  useEffect(() => {
    if (dialog) return;
    function shortcut(event: KeyboardEvent) {
      if (!(event.target instanceof Element)) return;
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.code !== 'KeyB' ||
        event.isComposing ||
        event.target.closest('input, textarea, [contenteditable=true], [role=dialog], [role=menu]')
      )
        return;
      event.preventDefault();
      if (event.repeat) return;
      if (event.target.closest('#directory')) trigger.current?.focus();
      setDirectoryOpen(v => !v);
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [dialog]);

  const heading = isRobot ? '机器人' : agentName + ' 会话';
  const current = isRobot ? robot?.name : session?.name;
  if (!data)
    return (
      <div className="empty-state" role="status">
        {error || '正在连接本机后台…'}
        {error && (
          <Button variant="outline" onClick={() => void refresh().catch(e => fail(e.message))}>
            重试
          </Button>
        )}
      </div>
    );
  return (
    <div className="workspace" data-directory={directoryOpen ? 'open' : 'closed'}>
      <header className="topbar">
        <div className="brand">
          <span>
            <Bot />
          </span>
          SessionToBot
        </div>
        <div className="crumbs">
          <Hint
            side="bottom"
            text={
              <>
                {toggleLabel} <Kbd>{/Mac/.test(navigator.platform) ? '⌘ B' : 'Ctrl B'}</Kbd>
              </>
            }
          >
            <Button
              ref={trigger}
              variant="ghost"
              size="icon-sm"
              aria-label={toggleLabel}
              aria-expanded={directoryOpen}
              aria-controls="directory"
              aria-keyshortcuts="Meta+B Control+B"
              onClick={() => setDirectoryOpen(v => !v)}
            >
              <PanelLeft />
            </Button>
          </Hint>
          <Separator orientation="vertical" className="h-4!" />
          <Breadcrumb aria-label="当前位置" className="min-w-0">
            <BreadcrumbList className="flex-nowrap text-[13px]">
              <BreadcrumbItem className="shrink-0">
                {current ? heading : <BreadcrumbPage>{heading}</BreadcrumbPage>}
              </BreadcrumbItem>
              {current && (
                <>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem className="min-w-0">
                    <BreadcrumbPage className="truncate font-medium">{current}</BreadcrumbPage>
                  </BreadcrumbItem>
                </>
              )}
            </BreadcrumbList>
          </Breadcrumb>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline" disabled={busy} className="mr-6">
              <Status variant="bridge" state={running ? 'running' : 'paused'} />
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuLabel>桥接服务</DropdownMenuLabel>
            <p className="muted px-2 pb-2">启停影响所有机器人，保留绑定关系。</p>
            <DropdownMenuSeparator />
            {running && robots.some(x => x.status === 'error') && (
              <DropdownMenuItem
                onSelect={() => run(() => call({ command: 'start' }), '已请求重连，请查看渠道状态')}
              >
                <RefreshCw />
                重试所有失败的连接
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onSelect={() =>
                run(
                  () => call({ command: running ? 'stop' : 'start' }),
                  running ? '桥接已停止' : '桥接已启动',
                )
              }
            >
              <Power />
              {running ? '停止桥接' : '启动桥接'}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <nav
        aria-label="机器人与 Agent"
        className="agents flex flex-col items-center gap-2 bg-sidebar border-r pt-4"
      >
        {[{ id: 'robot', name: '机器人' }, ...agents].map(({ id, name }) => (
          <Button
            key={id}
            variant="ghost"
            aria-current={id === tab}
            aria-label={name}
            onClick={() => {
              setDirectoryOpen(true);
              navigate(id);
            }}
          >
            <Logo id={id} className="size-5!" />
            {name.split(' ')[0]}
          </Button>
        ))}
      </nav>
      <Directory
        key={tab}
        positions={positions.current}
        hidden={!directoryOpen}
        {...{ tab, items, groups, open, channels }}
        title={isRobot ? '机器人列表' : heading}
        showResults={showDirectory}
        loading={!showDirectory && !listError}
        refreshing={refreshing}
        active={isRobot ? robot?.id : selection[tab]}
        query={queries[tab] ?? ''}
        setQuery={v => search({ ...queries, [tab]: v })}
        select={id => navigate(tab, id)}
        refresh={refreshSessions}
      />
      <main
        ref={main}
        tabIndex={-1}
        className="min-w-0 overflow-auto"
        key={JSON.stringify([tab, isRobot ? robot?.id : selection[tab]])}
      >
        <div className="paper">
          {(error || listError) && (
            <Alert variant="destructive" className="mb-4">
              <AlertDescription>
                {error}
                {listError && (
                  <p>
                    无法读取会话列表。{listError}
                    {sessionRead.items && ' 当前显示上次成功读取的会话。'}
                  </p>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={refreshing}
                  onClick={() => {
                    if (error) void refresh().catch(e => fail(e.message));
                    if (listError) refreshSessions();
                  }}
                >
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {refreshing && !isRobot && (
            <p role="status" className="flex gap-2 muted">
              <Spinner />
              正在刷新会话…
            </p>
          )}
          {isRobot ? (
            <RobotView
              {...{ view, channels, show, open, run, busy }}
              removed={robotRemoved}
              go={() => binding && navigate(binding.agent, binding.sessionId, true)}
            />
          ) : (
            showDirectory &&
            items.length > 0 && (
              <SessionView
                {...{ view, show, open, channels }}
                fromList={!!picked[tab]}
                go={() => robot && navigate('robot', robot.id, true)}
              />
            )
          )}
        </div>
      </main>
      {dialog?.type === 'setup' && (
        <SetupDialog
          {...dialog}
          agentName={agentName}
          executionHint={view.executionHint}
          close={close}
          saved={saved}
        />
      )}
      {dialog?.type === 'unbind' && (
        <UnbindDialog
          robot={dialog.robot}
          sessionName={dialog.sessionName}
          sessionId={dialog.binding.sessionId}
          close={close}
          confirm={async () => {
            try {
              await call({
                command: 'channel.unbind',
                data: { robotId: dialog.robot.id, bindingId: dialog.binding.id },
              });
            } catch (e) {
              void refresh().catch(e => fail(e.message));
              throw e;
            }
            setData(
              old =>
                old && { ...old, bindings: old.bindings.filter(b => b.id !== dialog.binding.id) },
            );
            done('会话已解绑');
          }}
        />
      )}
      {dialog?.type === 'bind' && (
        <BindDialog
          {...dialog}
          {...{ robots, channels, peers, open, close }}
          executionHint={view.executionHint}
          conflict={
            error ||
            listError ||
            (binding
              ? '会话已有绑定，请刷新列表后核对。'
              : !session ||
                  session.cwd !== dialog.session.cwd ||
                  ['busy', 'unavailable'].includes(session.availability ?? '')
                ? '会话目录已变化或会话不可用，请刷新后核对。'
                : '')
          }
          bind={id => bind(dialog.session, dialog.agent, id)}
          refresh={async () => {
            const next = await refresh();
            const target = await call({
              command: 'agents.session.show',
              data: { agent: dialog.agent, sessionId: dialog.session.id },
            });
            if (
              next.bindings.some(b => b.agent === dialog.agent && b.sessionId === target.id) ||
              target.cwd !== dialog.session.cwd ||
              ['busy', 'unavailable'].includes(target.availability ?? '')
            ) {
              refreshSessions();
              close();
              toast.error('会话绑定、目录或状态已变更，请重新核对。');
            } else if (
              listError ||
              !session ||
              session.cwd !== target.cwd ||
              session.availability !== target.availability
            )
              refreshSessions();
          }}
        />
      )}
      {dialog?.type === 'archive' && (
        <Dialog
          open
          onOpenChange={v => {
            if (!v) close();
          }}
        >
          <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>机器人历史</DialogTitle>
              <DialogDescription>
                {dialog.robot.name} · 包含历次绑定的收发记录，仅供查看。
              </DialogDescription>
            </DialogHeader>
            <History robot={dialog.robot} />
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
const root = createRoot(document.getElementById('root')!);
login()
  .then(() =>
    root.render(
      <TooltipProvider delayDuration={350}>
        <App />
        <Toaster closeButton />
      </TooltipProvider>,
    ),
  )
  .catch(e =>
    root.render(
      <p role="alert" className="p-6">
        {e.message}
      </p>,
    ),
  );
