'use client';
import claudeIcon from './claude.png';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { applyLatest, applyOlder, refreshSegments, type DetailView } from './session-history';
import type {
  RobotMessage,
  SessionWorkspace as WorkspaceDetail,
  WorkspaceHistory,
  WorkspaceSession,
} from '../../core/models.ts';
import type { ControlRequest } from '../../infrastructure/ipc/control-protocol.ts';

import { Icon } from './icons';
import {
  channelIcon,
  channelName,
  CreateButtons,
  permissions,
  agentName,
  RobotConnection,
  agentLabels,
  modeLabels,
} from './workspace-ui';
import { sessionTitle } from './session-list';
import codexIcon from './robot-codex.png';

type Call = <T>(command: ControlRequest) => Promise<T>;
type Props = {
  fromList: boolean;
  blocked: boolean;
  call: Call;
  session: WorkspaceSession;
  onRobot(id: string): void;
  onManualSetup(pending?: string): void;
  onCreate(channel: string): void;
};

const sourceLabels = { desktop: '桌面端', cli: 'Codex CLI', unknown: '来源未确认' } as const;

const desktopLabels: Record<string, string> = {
  ready: '就绪',
  busy: '会话忙碌',
  not_loaded: '请在桌面打开会话',
  unsupported: '当前平台或版本暂不支持',
};

const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : '读取会话失败');

export default function SessionDetail({
  fromList,
  blocked,
  session,
  call,
  onManualSetup,
  onCreate,
  onRobot,
}: Props) {
  const [view, setView] = useState<DetailView>();
  const visible = useRef(view);
  useEffect(() => {
    visible.current = view;
  }, [view]);
  const [error, setError] = useState('');
  const [paging, setPaging] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsButton = useRef<HTMLButtonElement>(null);
  function closeDetails() {
    setDetailsOpen(false);
  }
  useEffect(() => {
    if (!detailsOpen) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      const button = detailsButton.current;
      if (button?.parentElement?.contains(document.activeElement)) button.focus();
      closeDetails();
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [detailsOpen]);
  const [retry, setRetry] = useState(0);
  const scrollArea = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ row: Element; offset: number } | undefined>(undefined);
  const nearLatest = useRef(true);
  const { agent, sessionId } = session;

  useEffect(() => {
    let active = true;
    let pending = false;
    let poll = 0;
    const key = { agent, sessionId };
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const detail = await call<WorkspaceDetail>({ command: 'getSessionWorkspace', key });
        if (!active) return;
        setView(current => {
          if (current?.detail.binding?.id !== detail.binding?.id) return { detail };
          return (current?.detail.binding?.executionRevision ?? 0) >
            (detail.binding?.executionRevision ?? 0)
            ? current
            : { ...current, detail };
        });
        setError('');
        if (!detail.binding) return;
        try {
          let latest = await call<WorkspaceHistory>({ command: 'listRobotMessages', key });
          if (active && detail.binding.channel === 'weixin') {
            latest = await refreshSegments(visible.current, latest, poll++, before =>
              call<WorkspaceHistory>({ command: 'listRobotMessages', key, before }),
            );
          }
          if (!active) return;
          setView(current => applyLatest(current, detail, latest));
          setHistoryError('');
        } catch (cause) {
          if (active) setHistoryError(errorMessage(cause));
        }
      } catch (cause) {
        if (active) setError(errorMessage(cause));
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 3_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [call, agent, sessionId, retry]);

  async function loadOlder() {
    const history = view?.history;
    if (!history?.nextCursor || paging) return;
    const before = history.nextCursor;
    setPaging(true);
    try {
      const older = await call<WorkspaceHistory>({
        command: 'listRobotMessages',
        key: { agent, sessionId },
        before,
      });
      const area = scrollArea.current;
      const row = area?.querySelector('li');
      if (row && area && older.bindingId === history.bindingId) {
        anchor.current = {
          row,
          offset: row.getBoundingClientRect().top - area.getBoundingClientRect().top,
        };
      }
      setView(current => applyOlder(current, history, older));
      setHistoryError('');
    } catch (cause) {
      setHistoryError(errorMessage(cause));
    } finally {
      setPaging(false);
    }
  }

  const detail = view?.detail;
  const binding = detail?.binding;
  const pending = detail?.provisioning && (detail.provisioning.channelId ?? 'dingtalk');
  const cannotBind = blocked || !!error || detail?.agentStatus !== 'available';
  const history = view?.history;
  const latestId = history?.items[0]?.id;
  useLayoutEffect(() => {
    nearLatest.current = true;
  }, [binding?.id]);
  useLayoutEffect(() => {
    if (nearLatest.current && scrollArea.current)
      scrollArea.current.scrollTop = scrollArea.current.scrollHeight;
  }, [latestId]);
  useLayoutEffect(() => {
    const saved = anchor.current;
    const area = scrollArea.current;
    if (saved && area?.contains(saved.row)) {
      area.scrollTop +=
        saved.row.getBoundingClientRect().top - area.getBoundingClientRect().top - saved.offset;
    }
    anchor.current = undefined;
  }, [history, paging]);
  return (
    <section className="session-detail" aria-labelledby="session-title">
      <header className="detail-heading">
        <h1 id="session-title" aria-live="polite">
          {sessionTitle(session)}
        </h1>
        <div
          className="detail-hover"
          onMouseEnter={() => setDetailsOpen(true)}
          onMouseLeave={event => {
            if (!event.currentTarget.querySelector(':focus-visible')) closeDetails();
          }}
          onBlur={event => {
            if (
              !event.currentTarget.contains(event.relatedTarget) &&
              !event.currentTarget.matches(':hover')
            )
              closeDetails();
          }}
        >
          <button
            ref={detailsButton}
            className="icon text-button"
            aria-label="会话详情"
            aria-expanded={detailsOpen}
            aria-controls="session-info"
            onFocus={() => setDetailsOpen(true)}
            onClick={() => setDetailsOpen(true)}
          >
            <Icon name="info" />
          </button>
          <section
            id="session-info"
            className="detail-card"
            hidden={!detailsOpen}
            aria-label="会话详情"
          >
            <dl>
              <dt>会话来源</dt>
              <dd>
                {agent === 'claude' ? 'Claude Code CLI' : sourceLabels[session.source ?? 'unknown']}
              </dd>
              <dt>会话 ID</dt>
              <dd>
                <code>{sessionId}</code>
              </dd>
              <dt>项目目录</dt>
              <dd>
                <code>{session.cwd}</code>
              </dd>
              <dt>会话状态</dt>
              <dd>{agentLabels[detail?.agentStatus ?? 'unknown']}</dd>
              {detail && !binding && (
                <>
                  <dt>绑定状态</dt>
                  <dd>未绑定</dd>
                </>
              )}
              {binding && (
                <>
                  <dt>机器人</dt>
                  <dd>{binding.robotName}</dd>
                  <dt>连接状态</dt>
                  <dd>
                    <RobotConnection channel={binding.channel} status={binding.status} />
                  </dd>
                  <dt>执行方式</dt>
                  <dd>{modeLabels[binding.executionMode]}</dd>
                </>
              )}
            </dl>
            {detail && binding && (
              <section className="session-setup" aria-labelledby="execution-mode-title">
                <h3 id="execution-mode-title">
                  {modeLabels[binding.executionMode] ?? binding.executionMode}
                </h3>
                <p className="muted" role="status">
                  {detail.readiness
                    ? desktopLabels[detail.readiness]
                    : agentLabels[detail.agentStatus]}
                </p>
                <p>{permissions(agent, binding.channel)}</p>
              </section>
            )}
          </section>
        </div>
      </header>
      {error && (
        <p className="inline-error" role="alert">
          {error}
          <button className="text-button" onClick={() => setRetry(value => value + 1)}>
            重试
          </button>
        </p>
      )}
      {!detail && !error && (
        <p className="muted" role="status">
          正在读取会话…
        </p>
      )}
      {detail && !binding && fromList && cannotBind && (
        <p role="status">会话暂时无法绑定，请刷新后重试。</p>
      )}
      {detail && !binding && !fromList && <p className="empty">请从中栏选中会话后绑定机器人。</p>}
      {detail && (
        <>
          <div className="context">
            {!binding ? (
              <span className="muted">未绑定机器人</span>
            ) : (
              <>
                <button className="secondary" onClick={() => onRobot(binding.robotId)}>
                  <Icon name="link-2" />
                  已绑定 {binding.robotName}
                </button>
                <RobotConnection channel={binding.channel} status={binding.status} />
              </>
            )}
            {detail.agentStatus !== 'available' && <span>{agentLabels[detail.agentStatus]}</span>}
          </div>
          <section className="detail-body" aria-labelledby="session-messages-title">
            <header className="session-message-heading">
              <h3 id="session-messages-title">对话记录</h3>
              <span className="muted">
                <Icon name="lock-keyhole" />
                只读
              </span>
            </header>
            {!binding && (
              <div className="empty-view">
                <p className="muted">暂无消息</p>
                <div className="session-channels">
                  <button disabled={!fromList || cannotBind} onClick={() => onManualSetup(pending)}>
                    绑定机器人
                  </button>
                  <CreateButtons
                    channels={detail.channels}
                    disabled={!fromList || cannotBind}
                    pending={pending}
                    create={onCreate}
                  />
                </div>
                {pending && (
                  <small>
                    已有{channelName(pending)}授权申请。更换渠道前请先取消或放弃本次授权。
                  </small>
                )}
              </div>
            )}
            {binding && historyError && (
              <p className="inline-error" role="alert">
                {historyError}
                <button className="text-button" onClick={() => setRetry(value => value + 1)}>
                  重试
                </button>
              </p>
            )}
            {binding && !history && !historyError && (
              <p className="muted" role="status">
                正在读取消息…
              </p>
            )}
            {history?.nextCursor && (
              <button
                type="button"
                className="secondary older-messages"
                disabled={paging}
                onClick={() => void loadOlder()}
              >
                {paging ? '正在读取…' : '查看更早消息'}
              </button>
            )}
            {history?.items.length === 0 && (
              <p className="empty">暂无机器人消息。消息经机器人收发后会显示在这里。</p>
            )}
            {binding && history && history.items.length > 0 && (
              <div
                className="session-message-scroll"
                ref={scrollArea}
                tabIndex={0}
                role="group"
                aria-label="机器人消息列表"
                onScroll={event => {
                  const area = event.currentTarget;
                  nearLatest.current = area.scrollHeight - area.scrollTop - area.clientHeight < 32;
                }}
              >
                <ol className="session-messages">
                  {[...history.items].reverse().map(message => (
                    <Message
                      platform={agent}
                      key={message.id}
                      message={message}
                      robotName={binding.robotName}
                      channel={binding.channel}
                    />
                  ))}
                </ol>
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}

const deliveryLabels = {
  submitted: '已提交至微信',
  waiting: '待补发 · 等待本人新消息',
  unknown: '发送结果未知，不重发',
  pending: '待提交',
  cancelled: '已取消',
};

export function Message({
  platform,
  message,
  robotName,
  channel,
}: {
  platform: string;
  message: RobotMessage;
  robotName: string;
  channel: string;
}) {
  const time = (
    <time dateTime={new Date(message.occurredAt).toISOString()}>
      {date.format(message.occurredAt)}
    </time>
  );
  if (message.direction === 'in')
    return (
      <li className="incoming">
        <div className="message-meta">
          <small>
            {message.speaker}发自{message.chatName}
          </small>
          {time}
          <strong>{robotName}</strong>
          <img src={channelIcon(channel)} alt={channelName(channel)} />
        </div>
        <p>{message.text}</p>
      </li>
    );
  const agent = message.origin === 'agent';
  return (
    <li className="outgoing">
      <img
        src={
          agent ? (platform === 'claude' ? claudeIcon.src : codexIcon.src) : channelIcon(channel)
        }
        alt=""
      />
      <div>
        <div className="message-meta">
          <strong>
            {agent ? agentName(platform) : message.origin === 'system' ? '系统提示' : '机器人发出'}
          </strong>
          <small>
            {message.deliveryState
              ? `${robotName} → ${message.chatName}`
              : `经${robotName}回复${message.chatName}`}
          </small>
          {message.deliveryState && (
            <small className="status" data-state={message.deliveryState}>
              {deliveryLabels[message.deliveryState]}
            </small>
          )}
          {time}
        </div>
        <p>{message.text}</p>
      </div>
    </li>
  );
}
