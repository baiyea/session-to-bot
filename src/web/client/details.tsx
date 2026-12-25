import { useEffect, useRef, useState, Fragment } from 'react';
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
  Popover,
  PopoverAnchor,
  PopoverContent,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  Alert,
  AlertTitle,
  AlertDescription,
} from './components/ui/new-york';
import {
  Ellipsis,
  ChevronRight,
  Folder,
  Link2,
  Info,
  Pencil,
  ArrowUpRight,
  Monitor,
  Hash,
  Unlink,
  MessagesSquare,
  LockKeyhole,
  CircleAlert,
  WifiOff,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Logo, CopyField, Status } from './controls';
import { History } from './history';
import { CreateButtons } from './bind';
import type { Data } from '../../core/commands';
import { call } from './requests';
type Robot = Data<'channel.robot.show'>;
type Platform = Data<'channel.list'>[number];
type Session = Data<'agents.session.show'>;
type Binding = Data<'channel.bind'>;
type View = {
  executionHint?: string;
  platform?: Platform;
  robot?: Robot;
  session?: Session;
  running: boolean;
  agent: string;
  agentName: string;
  channelName: string;
  binding?: Binding;
};
export type Panel =
  | { type: 'bind'; session: Session; agent: string; chosen?: string; error?: string }
  | { type: 'setup'; platform: Platform; robot?: Robot; session?: Session; agent: string }
  | { type: 'unbind'; robot: Robot; binding: Binding; sessionName: string }
  | { type: 'archive'; robot: Robot };
function Connection({ robot, running, channelName, binding }: View) {
  if (!robot) return null;
  const state = !binding ? 'idle' : running ? robot.status : 'stopped';
  return <Status variant="channel" state={state} prefix={channelName} />;
}
function Facts({ detail = false, ...view }: View & { detail?: boolean }) {
  const { session, robot, agentName } = view;
  if (!session) return null;
  const source =
    session.source === 'desktop'
      ? '桌面端'
      : session.source === 'cli'
        ? agentName + ' CLI'
        : session.source || '来源未确认';
  const fields: [string, ReactNode][] = [
    ['项目目录', session.cwd ? <CopyField label="项目目录" value={session.cwd} /> : '未提供'],
    ['会话 ID', <CopyField label="会话 ID" value={session.id} />],
  ];
  const status: [string, ReactNode] = ['会话状态', <Status state={session.availability} />];
  if (detail) {
    fields.reverse();
    fields.unshift(['会话来源', source]);
    fields.push(status);
    if (robot) fields.push(['机器人', robot.name], ['连接状态', <Connection {...view} />]);
    else fields.push(['绑定状态', '未绑定']);
  } else fields.unshift(status);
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
      {detail && (view.platform?.bindingHint || view.executionHint) && (
        <section className="mt-4 pt-4 border-t border-(--border) grid gap-1">
          <strong>{agentName} 原会话</strong>
          {view.platform?.bindingHint && <p>{view.platform.bindingHint}</p>}
          {view.executionHint && <small>{view.executionHint}</small>}
        </section>
      )}
    </>
  );
}

function Details(props: View) {
  const [visible, show] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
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
              const first = document.querySelector<HTMLButtonElement>('#session-info button');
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
          if (e.target instanceof Node && anchor.current?.contains(e.target)) e.preventDefault();
        }}
        onEscapeKeyDown={() => anchor.current?.focus()}
      >
        <h3>会话详情</h3>
        <Facts {...props} detail />
      </PopoverContent>
    </Popover>
  );
}

export function RobotView({
  view,
  channels,
  go,
  show,
  open,
  run,
  busy,
  removed,
}: {
  view: View;
  channels: Platform[];
  go: () => void;
  show: (p: Panel) => void;
  open: (id: string, editing?: boolean) => void;
  run: (action: () => Promise<unknown>, message: string) => void;
  busy: boolean;
  removed: boolean;
}) {
  const { robot, session, running, channelName, binding, agent, agentName, platform } = view;
  if (removed)
    return (
      <p className="empty-state muted" role="status">
        机器人已移除，请重新选择机器人。
      </p>
    );
  if (!robot)
    return (
      <Empty>
        <EmptyTitle>还未添加机器人</EmptyTitle>
        <div className="actions">
          <CreateButtons channels={channels} open={open} />
        </div>
      </Empty>
    );
  return (
    <>
      <div className="titlebar">
        <h1 tabIndex={-1}>{robot.name}</h1>
        <Connection {...view} />
        <div className="ml-auto flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!platform || !!platform.editDisabledReason}
            aria-describedby={platform?.editDisabledReason ? 'robot-edit-reason' : undefined}
            onClick={() => open(robot.channelId, true)}
          >
            <Pencil />
            编辑
          </Button>
          {session && (
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive hover:text-destructive"
              onClick={() =>
                binding && show({ type: 'unbind', binding, robot, sessionName: session.name })
              }
            >
              解除绑定
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label="更多操作">
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={!platform || busy}
                onSelect={() =>
                  run(
                    () => call({ command: 'channel.robot.test', data: { robotId: robot.id } }),
                    '连接测试通过',
                  )
                }
              >
                测试连接
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => show({ type: 'archive', robot })}>
                机器人历史
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={busy}
                onSelect={() => {
                  if (confirm('删除「' + robot.name + '」及其绑定？此操作无法撤销。'))
                    run(
                      () => call({ command: 'channel.robot.remove', data: { robotId: robot.id } }),
                      '机器人已删除',
                    );
                }}
              >
                删除机器人
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {platform?.editDisabledReason && (
        <p id="robot-edit-reason" className="muted mt-3">
          {platform.editDisabledReason}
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
            {channelName}
            {robot.status === 'error' ? '连接失败' : '连接中断，正在重连'}
          </AlertTitle>
          <AlertDescription>
            {robot.status === 'error'
              ? '绑定关系已保留。请核对网络和授权，再从桥接菜单重试。'
              : '绑定关系已保留。恢复连接后才能收发消息。'}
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
              <Logo id={robot.channelId} />
              <div>
                <strong>{robot.name}</strong>
                {robot.appId && (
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
              {session && <Logo id={agent} />}
              <div>
                <strong>{session ? session.name : '暂无会话'}</strong>
                <small>{session ? agentName + ' 会话' : '尚未绑定'}</small>
              </div>
            </div>
          </div>
          {platform?.setupHint && <p className="muted my-3">{platform.setupHint}</p>}
          {session ? (
            <Facts {...view} />
          ) : (
            <p className="muted my-4">请在左栏打开 Agent，从中栏选中会话后绑定机器人。</p>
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
            {binding && <History key={binding.id} robot={robot} bindingId={binding.id} preview />}
          </Card>
        </section>
      )}
    </>
  );
}

export function SessionView({
  view,
  go,
  show,
  open,
  channels,
  fromList,
}: {
  view: View;
  go: () => void;
  show: (p: Panel) => void;
  open: (id: string) => void;
  channels: Platform[];
  fromList: boolean;
}) {
  const { robot, session, agent, agentName, binding } = view;
  if (!session) return <p className="empty-state muted">请从中栏选择会话</p>;
  if (binding && !robot) return <p role="status">正在同步绑定的机器人…</p>;
  const disabled = ['busy', 'unavailable'].includes(session.availability ?? '');
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <h1 tabIndex={-1}>{session.name}</h1>
        <Details {...view} />
      </div>
      <div className="context mt-3">
        {robot ? (
          <>
            <Button size="sm" variant="outline" className="max-w-full" onClick={go}>
              <Link2 /> <span className="truncate">已绑定 {robot.name}</span>
            </Button>
            <Connection {...view} />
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
      {!robot && !disabled && view.executionHint && (
        <div className="flex items-center gap-2 mt-3">
          <Status state={session.availability} />
          <p className="muted">{view.executionHint}</p>
        </div>
      )}
      {disabled && (
        <Alert data-tone="warning" className="mt-5">
          <CircleAlert />
          <AlertTitle>
            {session.availability === 'busy' ? agentName + ' 会话正忙' : '会话暂不可用'}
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
        {robot && binding ? (
          <History key={binding.id} bindingId={binding.id} robot={robot} />
        ) : (
          <Empty className="mt-6 min-h-[360px] border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MessagesSquare />
              </EmptyMedia>
              <EmptyTitle>暂无对话记录</EmptyTitle>
              <EmptyDescription>
                {fromList
                  ? '绑定机器人后，这里会显示通过它收发的消息。'
                  : '请从中栏重新选择会话后绑定机器人。'}
              </EmptyDescription>
            </EmptyHeader>
            {!robot && fromList && (
              <div className="flex justify-center flex-wrap gap-2">
                <Button disabled={disabled} onClick={() => show({ type: 'bind', session, agent })}>
                  <Link2 />
                  绑定已有机器人
                </Button>
                <CreateButtons {...{ channels, open, disabled }} />
              </div>
            )}
          </Empty>
        )}
      </section>
    </>
  );
}
