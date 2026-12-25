import { useEffect, useLayoutEffect, useRef, useState, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Button,
  Badge,
  Card,
  CardHeader,
  CardTitle,
  CardAction,
  CardContent,
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
  TooltipProvider,
  Toaster,
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Kbd,
  ScrollArea,
  Spinner,
  Skeleton,
  SidebarHeader,
  SidebarInput,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
  Popover,
  PopoverAnchor,
  PopoverContent,
  Separator,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  Alert,
  AlertTitle,
  AlertDescription,
} from '../../../src/web/client/components/ui/new-york';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Plus,
  Search,
  Folder,
  Link2,
  RefreshCw,
  Info,
  Pencil,
  ArrowUpRight,
  Monitor,
  Hash,
  Unlink,
  MessagesSquare,
  LockKeyhole,
  PanelLeft,
  CircleAlert,
  Power,
  WifiOff,
} from 'lucide-react';
import { toast } from 'sonner';
import { DingChat } from './ding-chat';
import { ChannelIcon, CopyField, Hint, Status } from './controls';
import { Bind, CreateButtons, Setup, Unbind } from './dialogs';
import {
  logos,
  scene,
  scenes,
  agentName,
  codexHint,
  isBlocked,
  channels,
  bindPreview,
  snapshot,
  sessions,
  labels,
  initialRobots,
  titleOf,
  permission,
  readiness,
  delivery,
  feishuSetup,
} from './data';
import './workspace.css';

function Connection({ robot, running }) {
  const state = !robot.sessionId ? 'idle' : running ? robot.status : 'stopped';
  return <Status variant="channel" state={state} prefix={channels[robot.channel]} />;
}

function Directory({
  hidden,
  tab,
  robots,
  robot,
  session,
  select,
  open,
  refresh,
  query,
  setQuery,
  firstFailure,
  refreshing,
}) {
  const isRobot = tab === 'robot';
  const type = isRobot ? '机器人' : '会话';
  const title = isRobot ? '机器人列表' : tab === 'codex' ? 'Codex 会话' : 'Claude Code 会话';
  const items = isRobot ? robots : sessions.filter(x => (x.agent ?? 'codex') === tab);
  const nameOf = isRobot ? x => x.name : titleOf;
  const visible = items.filter(x =>
    [nameOf(x), x.sessionId, x.cwd].some(v =>
      v?.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  const entries = useRef(null);
  const [collapsed, collapse] = useState({});
  const active = isRobot ? robot : session;
  useLayoutEffect(() => {
    if (active) collapse(old => ({ ...old, [isRobot ? active.channel : active.cwd]: false }));
  }, [tab, active]);
  useLayoutEffect(() => {
    entries.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [tab, active, collapsed, hidden]);
  return (
    <aside
      id="directory"
      hidden={hidden}
      className="flex flex-col overflow-hidden bg-sidebar border-r"
      aria-label={title}
    >
      <SidebarHeader className="gap-3 pt-4 px-3 pb-1">
        <div className="flex items-center gap-2 pl-1.5">
          <h2 className="text-[15px]">{title}</h2>
          {!firstFailure && (
            <Badge variant="secondary" className="rounded-sm px-1.5 bg-zinc-200/60 text-zinc-600">
              {visible.length}
            </Badge>
          )}
          {!isRobot && !firstFailure && (
            <Hint text="刷新会话">
              <Button
                className="ml-auto"
                variant="ghost"
                size="icon-sm"
                aria-label="刷新会话"
                disabled={refreshing}
                onClick={refresh}
              >
                <RefreshCw />
              </Button>
            </Hint>
          )}
          {isRobot && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label="添加机器人">
                  <Plus />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {Object.entries(channels).map(([id, label]) => (
                  <DropdownMenuItem key={id} onSelect={() => open(id)}>
                    <ChannelIcon channel={id} className="size-4" />
                    {label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {!firstFailure && (
          <label className="relative">
            <Search className="absolute left-2.5 top-2 size-4 text-muted-foreground" />
            <SidebarInput
              type="search"
              className="pl-8"
              placeholder={isRobot ? '搜索机器人' : '搜索会话或目录'}
              aria-label={'搜索' + type}
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') setQuery('');
              }}
            />
          </label>
        )}
      </SidebarHeader>
      {!firstFailure && (
        <SidebarContent ref={entries} className="entries overflow-hidden">
          <ScrollArea className="min-h-0 h-full">
            <div className="px-3 pb-4">
              {Object.entries(isRobot ? channels : labels).map(([id, label]) => {
                const group = visible.filter(x => (isRobot ? x.channel : x.cwd) === id);
                if (!isRobot && !group.length) return null;
                const expanded = query ? true : !collapsed[id];
                return (
                  <Collapsible
                    asChild
                    key={id}
                    open={expanded}
                    onOpenChange={v => collapse({ ...collapsed, [id]: !v })}
                  >
                    <SidebarGroup aria-label={label} className="p-0 mt-4">
                      <div className="flex items-center mb-2">
                        <SidebarGroupLabel asChild className="gap-2.5 flex-1 min-w-0">
                          <CollapsibleTrigger disabled={!!query} title={isRobot ? label : id}>
                            {isRobot ? <ChannelIcon channel={id} className="size-4" /> : <Folder />}
                            <span className="truncate">{label}</span>
                            {!query && (
                              <ChevronDown
                                className={'ml-auto size-3.5! ' + (!expanded ? '-rotate-90' : '')}
                              />
                            )}
                          </CollapsibleTrigger>
                        </SidebarGroupLabel>
                        {isRobot && (
                          <Hint text={'添加' + label + '机器人'}>
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={'添加' + label + '机器人'}
                              onClick={() => open(id)}
                            >
                              <Plus />
                            </Button>
                          </Hint>
                        )}
                      </div>
                      <CollapsibleContent>
                        <SidebarMenu>
                          {group.map(item => {
                            const name = nameOf(item),
                              key = isRobot ? item.id : item.sessionId;
                            const duplicate = items.some(x => x !== item && nameOf(x) === name);
                            const peer = isRobot
                              ? sessions.find(x => x.sessionId === item.sessionId)
                              : robots.find(x => x.sessionId === item.sessionId);
                            const text =
                              name +
                              (duplicate ? ' · ' + key : '') +
                              '，' +
                              (peer
                                ? '已绑定 / ' + (isRobot ? titleOf(peer) : peer.name)
                                : '未绑定');
                            return (
                              <SidebarMenuItem key={key}>
                                <Hint text={text} side="right">
                                  <SidebarMenuButton
                                    className="item pl-[34px] pr-2.5"
                                    isActive={item === active}
                                    aria-current={item === active}
                                    aria-label={text}
                                    onClick={() => select(key)}
                                  >
                                    <span className="truncate flex-1">{name}</span>
                                    {duplicate && <small>{key.slice(-6)}</small>}
                                    {peer && <Link2 className="size-3.5!" />}
                                  </SidebarMenuButton>
                                </Hint>
                              </SidebarMenuItem>
                            );
                          })}
                        </SidebarMenu>
                        {!group.length && !query.trim() && (
                          <p className="muted ml-[34px]">暂无机器人</p>
                        )}
                      </CollapsibleContent>
                    </SidebarGroup>
                  </Collapsible>
                );
              })}
              {!visible.length && (!isRobot || query.trim()) && (
                <div className="muted mt-8 text-center">
                  <p>{query.trim() ? '没有匹配的' + type : '暂无可选会话'}</p>
                  {query.trim() && (
                    <Button variant="link" size="sm" onClick={() => setQuery('')}>
                      清除搜索
                    </Button>
                  )}
                </div>
              )}
            </div>
          </ScrollArea>
        </SidebarContent>
      )}
    </aside>
  );
}

function Facts({ session, robot, running, detail = false }) {
  const source =
    { desktop: '桌面端', cli: agentName(session) + ' CLI' }[session.source] ?? '来源未确认';
  const state = session.detailStatus || session.availability;
  const id = ['会话 ID', <CopyField label="会话 ID" value={session.sessionId} />];
  const path = ['项目目录', <CopyField label="项目目录" value={session.cwd} />];
  const status = <Status state={state} />;
  const fields = detail
    ? [['会话来源', source], id, path, ['会话状态', status]]
    : [['会话状态', status], path, id];
  if (detail) {
    if (robot)
      fields.push(
        ['机器人', robot.name],
        ['连接状态', <Connection robot={robot} running={running} />],
      );
    else fields.push(['绑定状态', '未绑定']);
  }
  return (
    <>
      <dl className="facts">
        {fields.map(([name, value]) => (
          <Fragment key={name}>
            <dt>
              {!detail &&
                (name === '会话状态' ? <Monitor /> : name === '项目目录' ? <Folder /> : <Hash />)}
              {name}
            </dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
      </dl>
      {detail && (robot || session.agent !== 'claude') && (
        <section className="mt-4 pt-4 border-t border-(--border) grid gap-1">
          <strong>{agentName(session)} 原会话</strong>
          {robot && <p>{permission(robot.channel)}</p>}
          {session.agent !== 'claude' && (
            <>
              <p>{isBlocked(session) ? '收发前请在官方 Desktop 中保持原会话打开。' : codexHint}</p>
              {readiness[session.readiness] && (
                <small>桌面共享 · {readiness[session.readiness]}</small>
              )}
            </>
          )}
        </section>
      )}
    </>
  );
}

function Details(props) {
  const [visible, show] = useState(false);
  const anchor = useRef(null);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  function enter() {
    clearTimeout(timer.current);
    show(true);
  }
  function leave() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (
        !anchor.current?.matches(':focus-visible') &&
        !document.getElementById('session-info')?.matches(':hover,:focus-within')
      )
        show(false);
    }, 120);
  }
  return (
    <Popover open={visible} onOpenChange={show}>
      <PopoverAnchor asChild>
        <Button
          ref={anchor}
          variant="ghost"
          size="icon-sm"
          aria-label="会话详情"
          aria-expanded={visible}
          aria-controls="session-info"
          onMouseEnter={enter}
          onMouseLeave={leave}
          onFocus={enter}
          onClick={enter}
          onBlur={leave}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              show(false);
              return;
            }
            if (e.key === 'Tab' && !e.shiftKey && visible) {
              const first = document.querySelector('#session-info button');
              if (first) {
                e.preventDefault();
                first.focus();
              }
            }
          }}
        >
          <Info className="text-muted-foreground" />
        </Button>
      </PopoverAnchor>
      <PopoverContent
        align="end"
        id="session-info"
        aria-label="会话详情"
        className="popover"
        onMouseEnter={() => clearTimeout(timer.current)}
        onMouseLeave={leave}
        onOpenAutoFocus={e => e.preventDefault()}
        onCloseAutoFocus={e => e.preventDefault()}
        onInteractOutside={e => {
          if (anchor.current?.contains(e.target)) e.preventDefault();
        }}
        onEscapeKeyDown={() => anchor.current?.focus()}
      >
        <h3>会话详情</h3>
        <Facts {...props} detail />
      </PopoverContent>
    </Popover>
  );
}

function RobotView({ robot, session, running, go, show, open, removed, reveal }) {
  if (removed)
    return (
      <Empty className="min-h-80" role="status">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Bot />
          </EmptyMedia>
          <EmptyTitle>所选机器人已移除</EmptyTitle>
          <EmptyDescription>请从机器人列表重新选择。</EmptyDescription>
        </EmptyHeader>
        <Button variant="outline" onClick={reveal}>
          返回机器人列表
        </Button>
      </Empty>
    );
  if (!robot)
    return (
      <Empty>
        <EmptyTitle>还未添加机器人</EmptyTitle>
        <div className="actions">
          <CreateButtons open={open} />
        </div>
      </Empty>
    );
  return (
    <>
      <div className="titlebar">
        <h1 tabIndex={-1}>{robot.name}</h1>
        <Connection robot={robot} running={running} />
        <div className="ml-auto flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={robot.channel === 'feishu'}
            aria-describedby={robot.channel === 'feishu' ? 'edit-limit' : undefined}
            onClick={() => show('edit')}
          >
            <Pencil />
            编辑
          </Button>
          {session && (
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              onClick={() => show('remove')}
            >
              解除绑定
            </Button>
          )}
        </div>
      </div>
      {robot.channel === 'feishu' && (
        <p className="muted mt-2" id="edit-limit">
          飞书仅支持新建应用，暂不支持重新授权。
        </p>
      )}
      {session && running && ['error', 'disconnected'].includes(robot.status) && (
        <Alert
          variant={robot.status === 'error' ? 'destructive' : 'default'}
          data-tone={robot.status === 'error' ? 'error' : 'warning'}
          className="mt-5"
        >
          <WifiOff />
          <AlertTitle>
            {channels[robot.channel]}
            {robot.status === 'error' ? '连接失败' : '连接中断，正在重连'}
          </AlertTitle>
          <AlertDescription>
            {robot.status === 'error'
              ? '绑定关系已保留。请检查网络和授权，然后在右上角桥接菜单中重试所有失败的连接。'
              : '绑定关系已保留。恢复连接后即可收发消息。'}
          </AlertDescription>
        </Alert>
      )}
      <Card className="binding mt-6">
        <CardHeader className="flex items-center justify-between">
          <CardTitle>
            <h2>绑定详情</h2>
          </CardTitle>
          {session && (
            <CardAction className="self-center">
              <Button size="sm" onClick={go}>
                查看会话
                <ArrowUpRight />
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          <div className="pair">
            <div className="endpoint">
              <ChannelIcon channel={robot.channel} />
              <div>
                <strong>{robot.name}</strong>
                {robot.appId && robot.channel !== 'weixin' && (
                  <small>
                    AppID · <span>{robot.appId}</span>
                  </small>
                )}
              </div>
            </div>
            <div className="joint">
              <Status state={session ? 'bound' : 'unbound'} />
            </div>
            <div className="endpoint flex-row-reverse text-right">
              {session && <img alt="" src={logos[session.agent ?? 'codex']} />}
              <div>
                <strong>{session ? titleOf(session) : '暂无会话'}</strong>
                <small>{session ? agentName(session) + ' 会话' : '尚未绑定'}</small>
              </div>
            </div>
          </div>
          {robot.channel === 'feishu' && <p className="muted my-3">{feishuSetup}</p>}
          {session ? (
            <Facts session={session} />
          ) : (
            <p className="muted my-4">请在左栏打开 Codex 或 Claude，从中栏选中会话后绑定机器人。</p>
          )}
        </CardContent>
      </Card>
      {session && (
        <section className="mt-6">
          <div className="spread mb-3">
            <h2>最近消息</h2>
            <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={go}>
              查看全部
              <ChevronRight />
            </Button>
          </div>
          <Card className="gap-0 py-0 overflow-hidden">
            {robot.messages.length ? (
              robot.messages.slice(-4).map((m, i) => (
                <div className="event" key={i}>
                  <ChannelIcon
                    channel={!m.incoming && m.who === 'Codex' ? 'codex' : robot.channel}
                  />
                  <strong className="truncate">
                    {m.incoming ? robot.name : m.who || robot.name}
                  </strong>
                  <span className="truncate">{m.text}</span>
                  <time>{m.time}</time>
                </div>
              ))
            ) : (
              <p className="muted p-6 text-center">暂无机器人收发记录</p>
            )}
          </Card>
        </section>
      )}
    </>
  );
}

function History({ robot }) {
  const [limit, setLimit] = useState(50);
  const [phase, setPhase] = useState(location.search === '?history-error' ? 'error' : 'ready');
  useEffect(() => {
    if (phase !== 'loading') return;
    const timer = setTimeout(() => setPhase('ready'), 850);
    return () => clearTimeout(timer);
  }, [phase]);
  const scroll = useRef(null);
  const offset = useRef(0);
  const loading = useRef(null);
  const retrying = useRef(false);
  useLayoutEffect(() => {
    if (phase === 'loading') loading.current?.focus();
    if (phase === 'ready' && retrying.current) {
      retrying.current = false;
      if (document.activeElement === document.body) scroll.current?.focus();
    }
  }, [phase]);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight - offset.current;
  }, [limit, phase]);
  if (phase === 'error')
    return (
      <Empty className="border min-h-80 mt-6">
        <EmptyMedia variant="icon">
          <CircleAlert />
        </EmptyMedia>
        <EmptyTitle>暂时无法读取对话记录</EmptyTitle>
        <EmptyDescription>请检查本机服务后重试，当前绑定不受影响。</EmptyDescription>
        <Button
          variant="outline"
          onClick={() => {
            retrying.current = true;
            setPhase('loading');
          }}
        >
          <RefreshCw />
          重新加载
        </Button>
      </Empty>
    );
  if (phase === 'loading')
    return (
      <div ref={loading} tabIndex={-1} role="status" className="grid gap-6 py-8">
        <p className="muted flex justify-center gap-2">
          <Spinner aria-hidden="true" />
          正在读取对话记录…
        </p>
        {[1, 2, 3, 4].map(i => (
          <Skeleton key={i} className="h-10 w-1/2 even:ml-auto even:w-1/3 rounded-lg" />
        ))}
      </div>
    );
  return (
    <>
      {robot.messages.length > limit && (
        <Button
          variant="outline"
          className="my-3"
          onClick={() => {
            offset.current = scroll.current.scrollHeight - scroll.current.scrollTop;
            setLimit(limit + 50);
            scroll.current.focus();
          }}
        >
          查看更早消息
        </Button>
      )}
      <div
        ref={scroll}
        tabIndex={0}
        role="group"
        aria-label="机器人消息列表"
        className="history overflow-auto"
      >
        {robot.messages.slice(-limit).map((m, i) => {
          const author = m.incoming ? robot.name : m.who || robot.name;
          const logo = !m.incoming && m.who === 'Codex' ? 'codex' : robot.channel;
          return (
            <article key={i} className={m.incoming ? 'mt-7 text-right' : 'mt-7'}>
              <div
                className={
                  m.incoming
                    ? 'flex flex-row-reverse items-center gap-2'
                    : 'flex items-center gap-2'
                }
              >
                <ChannelIcon className="size-6 rounded-md" channel={logo} />
                <strong>{author}</strong>
                <small>
                  {m.chat ? '经' + robot.name + '回复' + m.chat : m.meta}　{m.time}
                </small>
              </div>
              <p
                className={
                  'whitespace-pre-wrap mt-2! ' +
                  (m.incoming
                    ? 'ml-auto! w-fit max-w-[85%] rounded-xl rounded-tr-sm bg-muted px-4 py-2.5 text-left'
                    : 'ml-8! leading-relaxed')
                }
              >
                {m.text}
              </p>
            </article>
          );
        })}
      </div>
    </>
  );
}

function SessionView({ robot, session, running, go, show, open, pending, tab, stale }) {
  if (!session)
    return (
      <p className="empty-state muted">
        {sessions.some(s => (s.agent ?? 'codex') === tab) ? '请从中栏选择会话' : '暂无可选会话'}
      </p>
    );
  const disabled = isBlocked(session) || stale;
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <h1 tabIndex={-1}>{titleOf(session)}</h1>
        <Details {...{ session, robot, running }} />
      </div>
      <div className="context mt-3">
        {robot ? (
          <>
            <Button size="sm" variant="outline" className="max-w-full" onClick={go}>
              <Link2 /> <span className="truncate">已绑定 {robot.name}</span>
            </Button>
            <Connection robot={robot} running={running} />
          </>
        ) : (
          <>
            <Badge variant="secondary">
              <Unlink />
              未绑定机器人
            </Badge>
            <code className="muted flex items-center gap-2">
              <Folder className="size-4 shrink-0" />
              {session.cwd}
            </code>
          </>
        )}
      </div>
      {!robot && !stale && !isBlocked(session) && session.agent !== 'claude' && (
        <div className="flex items-center gap-2 mt-3">
          <Status state={session.detailStatus || session.availability} />
          <p className="muted">{codexHint}</p>
        </div>
      )}
      {isBlocked(session) && (
        <Alert data-tone="warning" className="mt-5">
          <CircleAlert />
          <AlertTitle>
            {session.availability === 'busy' ? agentName(session) + ' 会话正忙' : '会话暂不可用'}
          </AlertTitle>
          <AlertDescription>请在任务结束或会话恢复后刷新列表。</AlertDescription>
        </Alert>
      )}
      <section className="mt-6 pt-5 border-t border-(--border)">
        <div className="spread">
          <h3>对话记录</h3>
          <Badge variant="outline" className="text-muted-foreground">
            <LockKeyhole />
            只读
          </Badge>
        </div>
        {robot?.messages.length ? (
          <History robot={robot} />
        ) : (
          <Empty className="mt-6 min-h-[360px] border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MessagesSquare />
              </EmptyMedia>
              <EmptyTitle>暂无对话记录</EmptyTitle>
              <EmptyDescription>
                {robot
                  ? '消息经机器人收发后会显示在这里。'
                  : '绑定机器人后，这里会显示通过它收发的消息。'}
              </EmptyDescription>
            </EmptyHeader>
            {!robot && (
              <div className="grid grid-cols-2 gap-2">
                <Button disabled={disabled} onClick={() => show('bind')}>
                  <Link2 />
                  绑定已有机器人
                </Button>
                <CreateButtons {...{ pending, open, disabled }} />
              </div>
            )}
          </Empty>
        )}
      </section>
    </>
  );
}

function App() {
  const [robots, setRobots] = useState(() =>
    scene === 'removed' ? initialRobots.filter(r => r.name !== '报告助手') : initialRobots,
  );
  const [running, setRunning] = useState(snapshot?.running ?? true);
  const sessionPreview = ['codex', 'weixin', 'refresh-error'].includes(scene);
  const [tab, setTab] = useState(
    scene === 'list-error' ? 'claude' : bindPreview || sessionPreview ? 'codex' : 'robot',
  );
  const [selectedRobot, setRobot] = useState(() => {
    if (scene === 'removed' || scene === 'feishu')
      return initialRobots.find(r => r.channel === 'feishu')?.id;
    if (scene === 'reconnect') return robots.find(r => r.status === 'disconnected')?.id;
    return robots[0]?.id;
  });
  const [selected, setSelected] = useState({
    codex: bindPreview ? sessions[0].sessionId : sessionPreview ? sessions[2].sessionId : null,
  });
  const selectedSession = selected[tab];
  const [dialog, setDialog] = useState(
    scene === 'weixin' ? 'preview-weixin' : bindPreview ? 'bind' : null,
  );
  const opener = useRef(null);
  const main = useRef(null);
  const focusResult = useRef(false);
  function focusHeading() {
    const target = main.current?.querySelector('h1') ?? main.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  }
  useLayoutEffect(() => {
    if (!dialog && focusResult.current) {
      focusResult.current = false;
      focusHeading();
    }
  }, [tab, selectedRobot, selectedSession, dialog]);
  const [directoryOpen, setDirectoryOpen] = useState(true);
  const trigger = useRef(null);
  const toggleLabel = directoryOpen ? '收起目录' : '展开目录';
  useEffect(() => {
    if (dialog) return;
    function shortcut(event) {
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
  function show(next) {
    if (next && !dialog) {
      opener.current = document.activeElement.closest('[role=menuitem]')
        ? document.querySelector('[aria-label="添加机器人"]')
        : document.activeElement;
    }
    setDialog(next);
  }
  useEffect(() => {
    if (dialog || !opener.current) return;
    const trigger = opener.current;
    opener.current = null;
    const timer = setTimeout(() => {
      if (document.activeElement === document.body) {
        const el =
          trigger.isConnected && trigger !== document.body
            ? trigger
            : document.querySelector(
                '#directory:not([hidden]) .entries [aria-current=true], button[aria-controls="directory"][aria-expanded="false"]',
              );
        el?.focus({ preventScroll: true });
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [dialog]);
  const [queries, search] = useState({
    robot: scene === 'removed' ? '报告助手' : '',
    codex: scene === 'refresh-error' ? '绑定' : '',
    claude: '',
  });
  const [pending, setPending] = useState({});
  const [failure, setFailure] = useState(
    scene === 'list-error' ? 'claude' : scene === 'refresh-error' ? 'codex' : null,
  );
  const [loading, setLoading] = useState({});
  const refreshing = !!loading[tab];
  const firstFailure = failure === tab && scene === 'list-error';
  const stale = failure === tab && !firstFailure;
  const isRobot = tab === 'robot';
  const robot = robots.find(x =>
    isRobot ? x.id === selectedRobot : selectedSession && x.sessionId === selectedSession,
  );
  const session = sessions.find(
    x => x.sessionId === (isRobot ? robot?.sessionId : selectedSession),
  );
  const scope = isRobot ? 'list' : selectedSession;
  const receipt = pending[scope];
  function defer(value) {
    const next = { ...pending };
    if (value) next[scope] = value;
    else delete next[scope];
    setPending(next);
  }
  function close() {
    if (isRobot) defer(null);
    show(null);
  }
  function open(channel) {
    show(receipt?.channel ?? channel);
  }
  function navigate(next, id) {
    if (next !== tab && main.current?.contains(document.activeElement)) focusResult.current = true;
    setTab(next);
    toast.dismiss();
    if (!id) return;
    if (next === 'robot') setRobot(id);
    else setSelected(old => ({ ...old, [next]: id }));
    const q = queries[next].trim().toLowerCase();
    const target =
      next === 'robot' ? robots.find(x => x.id === id) : sessions.find(x => x.sessionId === id);
    if (
      !target ||
      ![target.name, target.title, target.cwd, target.sessionId].some(v =>
        v?.toLowerCase().includes(q),
      )
    )
      search({ ...queries, [next]: '' });
  }
  function save(value, message) {
    opener.current = null;
    focusResult.current = true;
    const update = robots.some(x => x.id === value.id);
    setRobots(update ? robots.map(x => (x.id === value.id ? value : x)) : [...robots, value]);
    if (isRobot) navigate(tab, value.id);
    defer(null);
    show(null);
    toast.success(message);
  }
  function refresh() {
    if (refreshing) return;
    setLoading(old => ({ ...old, [tab]: true }));
    setTimeout(() => {
      setLoading(old => ({ ...old, [tab]: false }));
      setFailure(old => (old === tab ? null : old));
      toast('已刷新离线列表，未连接 ' + (tab === 'claude' ? 'Claude Code' : 'Codex') + '。');
    }, 550);
  }
  function reveal() {
    setDirectoryOpen(true);
    requestAnimationFrame(() => document.querySelector('#directory input')?.focus());
  }
  const props = { robot, session, running, open, show };
  const last = snapshot?.lastDelivery;
  const heading = isRobot ? '机器人' : tab === 'codex' ? 'Codex 会话' : 'Claude Code 会话';
  const current = isRobot ? robot?.name : session ? titleOf(session) : null;
  return (
    <div className="preview" data-directory={directoryOpen ? 'open' : 'closed'}>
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
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              aria-label="切换演示场景"
            >
              {snapshot && !bindPreview ? '本机快照 · ' + snapshot.date : '示例数据'}
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuLabel>离线演示</DropdownMenuLabel>
            <p className="muted px-2 pb-2">切换后重置示例数据。</p>
            <DropdownMenuSeparator />
            {Object.entries(scenes).map(([key, label]) => (
              <DropdownMenuItem
                key={key}
                aria-current={key === (scene || 'demo')}
                className="aria-[current=true]:bg-muted"
                onSelect={() => {
                  location.search = key;
                }}
              >
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline" className="mr-6">
              <Status variant="bridge" state={running ? 'running' : 'paused'} />
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuLabel>桥接服务</DropdownMenuLabel>
            <p className="muted px-2 pb-2">
              启停影响所有机器人，保留绑定关系。
              {last
                ? ' 最近处理 ' +
                  (delivery[last.status] ?? last.status) +
                  ' ' +
                  new Date(last.updatedAt).toLocaleString()
                : !snapshot
                  ? ' 最近处理 已回复 10:21（示例）'
                  : ''}
            </p>
            <DropdownMenuSeparator />
            {running && robots.some(x => x.sessionId && x.status === 'error') && (
              <DropdownMenuItem
                onSelect={() => {
                  setRobots(
                    robots.map(x =>
                      x.sessionId && x.status === 'error' ? { ...x, status: 'connected' } : x,
                    ),
                  );
                  toast.success('已模拟重试所有失败的连接');
                }}
              >
                <RefreshCw />
                重试所有失败的连接
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onSelect={() => {
                setRunning(!running);
                toast(running ? '桥接已停止' : '桥接已启动');
              }}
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
        {Object.entries({ robot: '机器人', codex: 'Codex', claude: 'Claude' }).map(([id, name]) => (
          <Button
            key={id}
            variant="ghost"
            aria-current={id === tab}
            aria-label={id === 'claude' ? 'Claude Code' : name}
            onClick={() => {
              setDirectoryOpen(true);
              navigate(id);
            }}
          >
            {logos[id] ? <img src={logos[id]} alt="" /> : <Bot className="size-5!" />}
            {name}
          </Button>
        ))}
      </nav>
      <Directory
        key={tab}
        hidden={!directoryOpen}
        {...{ robots, robot, session, tab, open, firstFailure, refreshing }}
        query={queries[tab]}
        setQuery={v => search({ ...queries, [tab]: v })}
        select={id => navigate(tab, id)}
        refresh={refresh}
      />
      <main
        ref={main}
        tabIndex={-1}
        className="min-w-0 overflow-auto"
        key={tab + (isRobot ? selectedRobot : selectedSession)}
      >
        <div className="paper">
          {refreshing && (
            <div role="status" className="flex items-center gap-2 text-muted-foreground mb-4">
              <Spinner aria-hidden="true" />
              正在刷新会话…
            </div>
          )}
          {failure === tab && !refreshing && (
            <Alert variant="destructive" data-tone="error" className="mb-5">
              <CircleAlert />
              <AlertTitle>{firstFailure ? '无法读取会话列表' : '会话列表刷新失败'}</AlertTitle>
              <AlertDescription className="flex! justify-between items-center! gap-3">
                {firstFailure
                  ? '请检查本机服务后重试。'
                  : '当前显示上次成功读取的会话，请重试后再绑定。'}
                <Button variant="outline" size="sm" onClick={refresh}>
                  <RefreshCw />
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {isRobot ? (
            <RobotView
              {...props}
              removed={!!selectedRobot && !robot}
              reveal={reveal}
              go={() => navigate(session.agent ?? 'codex', session.sessionId)}
            />
          ) : (
            !firstFailure && (
              <SessionView
                key={selectedSession}
                tab={tab}
                stale={stale}
                {...props}
                pending={receipt}
                go={() => navigate('robot', robot.id)}
              />
            )
          )}
        </div>
      </main>
      {dialog === 'remove' && (
        <Unbind
          {...{ close, robot, session }}
          confirm={() => save({ ...robot, sessionId: null, messages: [] }, '会话已解绑')}
        />
      )}
      {(dialog === 'bind' || dialog === 'preview-weixin') && (
        <Bind
          previewWeixin={dialog === 'preview-weixin'}
          {...{ close, robots, session, open }}
          pending={receipt}
          save={chosen =>
            save({ ...chosen, sessionId: selectedSession, messages: [] }, '会话绑定已保存')
          }
        />
      )}
      {(dialog === 'edit' || Object.hasOwn(channels, dialog)) && (
        <Setup
          {...{ robots, close, pending, defer }}
          edit={dialog === 'edit' ? robot : null}
          channel={dialog === 'edit' ? robot.channel : dialog}
          session={isRobot ? null : session}
          discard={() => {
            defer(null);
            close();
          }}
          submit={value => save(value, isRobot ? '机器人已保存' : '机器人已绑定')}
        />
      )}
    </div>
  );
}

const root = document.getElementById('root');
createRoot(root).render(
  <TooltipProvider delayDuration={350}>
    {scene === 'ding-chat' ? <DingChat /> : <App />}
    <Toaster closeButton />
  </TooltipProvider>,
);
