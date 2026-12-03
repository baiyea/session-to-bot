'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { applyLatest, applyOlder, type DetailView } from './session-history';
import type {
  ExecutionMode,
  ProvisioningInvitation,
  ProvisioningStatus,
  RobotMessage,
  SessionKey,
  SessionWorkspace as WorkspaceDetail,
  WorkspaceBinding,
  WorkspaceHistory,
  WorkspaceSession,
} from '../../core/contracts.ts';
import type { ControlRequest } from '../../core/control-protocol.ts';

import { Icon } from './icons';
import { RobotConnection, agentLabels, modeLabels } from './workspace-ui';
import { sessionTitle } from './session-list';
import codexIcon from './robot-codex.png';
import dingTalkIcon from './robot-dingtalk.png';

type Call = <T>(command: ControlRequest) => Promise<T>;
type Props = {
  fromList: boolean;
  blocked: boolean;
  call: Call;
  session: WorkspaceSession;
  onRobot(id: string): void;
  onManualSetup(): void;
};

const sourceLabels = { desktop: '桌面端', cli: 'Codex CLI', unknown: '来源未确认' } as const;

const desktopLabels = {
  ready: '就绪',
  busy: '会话忙碌',
  not_loaded: '请在桌面打开会话',
  unsupported: '当前平台或版本暂不支持',
  policy_unverified: '无法验证受管权限',
};

const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : '读取会话失败');

function DingTalkRegistration({
  blocked,
  invitation,
  session,
  call,
  onInvitation,
  onBack,
}: {
  blocked: boolean;
  invitation?: ProvisioningInvitation;
  session: SessionKey;
  call: Call;
  onInvitation(invitation: ProvisioningInvitation): void;
  onBack(id?: string): void;
}) {
  const [status, setStatus] = useState<ProvisioningStatus>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const id = invitation?.id;

  async function start() {
    setBusy(true);
    setError('');
    try {
      onInvitation(
        await call<ProvisioningInvitation>({
          command: 'startProvisioning',
          channel: 'dingtalk',
          key: session,
        }),
      );
      setStatus({ state: 'pending' });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!id) return;
    let active = true;
    let pending = false;
    async function check() {
      if (!id || pending) return;
      pending = true;
      try {
        const next = await call<ProvisioningStatus>({ command: 'provisioningStatus', id });
        if (active) {
          setStatus(next);
          setError('');
        }
      } catch (cause) {
        if (active) setError(errorMessage(cause));
      } finally {
        pending = false;
      }
    }
    void check();
    const timer = setInterval(() => {
      void check();
    }, 1_500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [call, id]);

  async function back() {
    if (!id || status?.state === 'expired' || status?.state === 'failed') return onBack(id);
    setBusy(true);
    try {
      const result = await call<ProvisioningStatus>({ command: 'cancelProvisioning', id });
      if (result.state === 'cancelled' || result.state === 'expired') onBack(id);
      else setStatus(result);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const confirmPending =
    (status?.state === 'pending' && status.saving) || (invitation && !invitation.qrCode && !status);
  const canScan =
    invitation?.qrCode && (status === undefined || status.state === 'pending') && !confirmPending;
  return (
    <section className="session-setup" aria-labelledby="registration-title">
      <h3 id="registration-title">扫码创建钉钉机器人</h3>
      {!invitation && <p className="empty">用钉钉扫码并确认创建，机器人将自动绑定到当前会话。</p>}
      {canScan && (
        <div className="registration-qr">
          {/* The daemon renders a local PNG for the provider’s one-time verification URL. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={invitation.qrCode} alt="钉钉扫码创建机器人的二维码" width={220} height={220} />
          <div>
            <p role="status">等待扫码</p>
            <p className="muted">在钉钉中确认创建后，这里会自动更新。</p>
            <a href={invitation.verificationUrl} target="_blank" rel="noopener noreferrer">
              打开钉钉授权页
            </a>
          </div>
        </div>
      )}
      {confirmPending && (
        <p className="empty" role="status">
          创建已确认，正在保存绑定…
        </p>
      )}
      {status?.state === 'bound' && (
        <p className="empty" role="status">
          机器人已绑定，正在加载详情…
        </p>
      )}
      {status?.state === 'expired' && (
        <p className="empty" role="status">
          二维码已过期，请重新获取。
        </p>
      )}
      {status?.state === 'cancelled' && (
        <p className="empty" role="status">
          扫码已取消。
        </p>
      )}
      {status?.state === 'failed' && (
        <p className="inline-error" role="alert">
          {status.message}
        </p>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="registration-actions">
        {!confirmPending &&
          status?.state !== 'bound' &&
          !(status?.state === 'failed' && status.retryable) && (
            <button type="button" className="secondary" disabled={busy} onClick={() => void back()}>
              返回绑定选项
            </button>
          )}
        {(!invitation ||
          status?.state === 'expired' ||
          status?.state === 'failed' ||
          status?.state === 'cancelled') && (
          <button type="button" disabled={busy || blocked} onClick={() => void start()}>
            {busy
              ? '正在处理…'
              : status?.state === 'failed' && status.retryable
                ? '重试保存'
                : '获取钉钉二维码'}
          </button>
        )}
      </div>
    </section>
  );
}

export default function SessionDetail({
  fromList,
  blocked,
  session,
  call,
  onManualSetup,
  onRobot,
}: Props) {
  const [view, setView] = useState<DetailView>();
  const [error, setError] = useState('');
  const [paging, setPaging] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [registration, setRegistration] = useState<ProvisioningInvitation | true>();
  const [dismissed, setDismissed] = useState<string>();
  const [confirmShared, setConfirmShared] = useState<'project' | 'desktop-queue'>();
  const [changingMode, setChangingMode] = useState(false);
  const [modeError, setModeError] = useState('');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsButton = useRef<HTMLButtonElement>(null);
  function closeDetails() {
    setDetailsOpen(false);
    setConfirmShared(undefined);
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
          const latest = await call<WorkspaceHistory>({ command: 'listRobotMessages', key });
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
  const cannotBind = blocked || !!error || detail?.agentStatus !== 'available';
  async function changeExecutionMode(mode: ExecutionMode) {
    if (!binding || changingMode) return;
    setChangingMode(true);
    setModeError('');
    try {
      const updated = await call<WorkspaceBinding>({
        command: 'setExecutionMode',
        robotId: binding.robotId,
        bindingId: binding.id,
        expectedRevision: binding.executionRevision,
        mode,
        ...(mode !== 'direct' ? { acceptSharedContext: true } : {}),
      });
      setView(current =>
        current &&
        current.detail.binding?.id === updated.id &&
        current.detail.binding.executionRevision <= updated.executionRevision
          ? {
              ...current,
              detail: { ...current.detail, binding: updated, desktopReadiness: undefined },
            }
          : current,
      );
      setConfirmShared(undefined);
    } catch (cause) {
      setModeError(errorMessage(cause));
    } finally {
      setChangingMode(false);
    }
  }
  useLayoutEffect(() => {
    setConfirmShared(undefined);
    setModeError('');
  }, [binding?.id, binding?.executionRevision]);

  const history = view?.history;
  const restored = detail?.provisioning?.id !== dismissed ? detail?.provisioning : undefined;
  const invitation = typeof registration === 'object' ? registration : restored;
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
            className="text-button"
            aria-expanded={detailsOpen}
            aria-controls="session-info"
            onFocus={() => setDetailsOpen(true)}
            onClick={() => setDetailsOpen(true)}
          >
            <Icon name="panel-right" />
            详情
          </button>
          <section
            id="session-info"
            className="detail-card"
            hidden={!detailsOpen}
            aria-label="会话详情"
          >
            <dl>
              <dt>会话来源</dt>
              <dd>{sourceLabels[session.source ?? 'unknown']}</dd>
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
                    <RobotConnection status={binding.status} />
                  </dd>
                  <dt>执行方式</dt>
                  <dd>{modeLabels[binding.executionMode]}</dd>
                </>
              )}
            </dl>
            {detail && binding && (
              <section className="session-setup" aria-labelledby="execution-mode-title">
                <h3 id="execution-mode-title">会话执行方式</h3>
                <p className="muted" role="status">
                  {binding.executionMode === 'project'
                    ? '项目会话已启用'
                    : binding.executionMode === 'desktop-queue'
                      ? detail.desktopReadiness
                        ? desktopLabels[detail.desktopReadiness]
                        : '正在核对桌面权限…'
                      : '直接续接原会话'}
                </p>
                {confirmShared ? (
                  <>
                    <p>
                      {confirmShared === 'project'
                        ? '项目会话会复制原会话历史。钉钉机器人随后使用该项目会话，机器人回复可能引用这段历史。'
                        : '桌面共享会让钉钉可用范围内的成员共享原会话历史。Windows 按 Desktop 当前权限执行，包括完全访问。请在钉钉管理可用范围。'}
                    </p>
                    <button
                      type="button"
                      disabled={changingMode}
                      onClick={() => void changeExecutionMode(confirmShared)}
                    >
                      {confirmShared === 'project' ? '确认启用项目会话' : '确认启用桌面共享'}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={changingMode}
                      onClick={() => {
                        setConfirmShared(undefined);
                        setModeError('');
                      }}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <>
                    {binding.executionMode !== 'project' && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={changingMode}
                        onClick={() => setConfirmShared('project')}
                      >
                        启用项目会话
                      </button>
                    )}
                    {binding.executionMode === 'direct' ? (
                      <button
                        type="button"
                        className="secondary"
                        disabled={changingMode}
                        onClick={() => setConfirmShared('desktop-queue')}
                      >
                        启用桌面共享
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="secondary"
                        disabled={changingMode}
                        onClick={() => void changeExecutionMode('direct')}
                      >
                        恢复直接续接
                      </button>
                    )}
                  </>
                )}
                {modeError && (
                  <p className="inline-error" role="alert">
                    {modeError}
                  </p>
                )}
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
      {detail && !binding && fromList && (registration || restored) && (
        <DingTalkRegistration
          key={invitation?.id}
          blocked={cannotBind}
          invitation={invitation}
          session={{ agent, sessionId }}
          call={call}
          onInvitation={setRegistration}
          onBack={id => {
            setDismissed(id);
            setRegistration(undefined);
          }}
        />
      )}
      {detail && !binding && fromList && !registration && !restored && (
        <section className="session-setup" aria-labelledby="session-setup-title">
          <h3 id="session-setup-title">未绑定机器人</h3>
          <p className="muted">
            {session.cwd} · {sessionId}
          </p>
          <div className="session-channels">
            <button type="button" disabled={cannotBind} onClick={onManualSetup}>
              绑定已有机器人
            </button>
            {detail.channels.some(
              channel => channel.id === 'dingtalk' && channel.setup === 'qr',
            ) && (
              <button
                type="button"
                className="secondary"
                disabled={cannotBind}
                onClick={() => setRegistration(true)}
              >
                <img src={dingTalkIcon.src} alt="" />
                钉钉扫码创建
              </button>
            )}
          </div>
        </section>
      )}
      {detail && binding && (
        <>
          <div className="context">
            <button className="secondary" onClick={() => onRobot(binding.robotId)}>
              <Icon name="link-2" />
              已绑定 {binding.robotName}
            </button>
            <RobotConnection status={binding.status} />
            <span className="muted">{modeLabels[binding.executionMode]}</span>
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
            {historyError && (
              <p className="inline-error" role="alert">
                {historyError}
                <button className="text-button" onClick={() => setRetry(value => value + 1)}>
                  重试
                </button>
              </p>
            )}
            {!history && !historyError && (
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
            {history && history.items.length > 0 && (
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
                    <Message key={message.id} message={message} robotName={binding.robotName} />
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

function Message({ message, robotName }: { message: RobotMessage; robotName: string }) {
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
          <img src={dingTalkIcon.src} alt="钉钉" />
        </div>
        <p>{message.text}</p>
      </li>
    );
  const agent = message.origin === 'agent';
  return (
    <li className="outgoing">
      <img src={agent ? codexIcon.src : dingTalkIcon.src} alt="" />
      <div>
        <div className="message-meta">
          <strong>
            {agent ? 'Codex' : message.origin === 'system' ? '系统提示' : '机器人发出'}
          </strong>
          <small>
            经{message.speaker}回复{message.chatName}
          </small>
          {time}
        </div>
        <p>{message.text}</p>
      </div>
    </li>
  );
}
