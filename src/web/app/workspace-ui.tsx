import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { BridgeStatus } from '../../core/models.ts';
import { Icon } from './icons';

export const agentLabels = {
  available: '可续接',
  busy: '处理中',
  unavailable: '暂不可用',
  unknown: '状态未知',
};
export const modeLabels: Record<string, string> = {
  'desktop-queue': '桌面共享',
  'claude-resume': 'CLI 原会话续接',
};
export const agentName = (agent: string) =>
  agent === 'claude' ? 'Claude Code' : agent === 'codex' ? 'Codex' : agent;
export const permissions = (agent: string) =>
  agent === 'claude'
    ? '钉钉可用范围内的成员将共享 Claude Code 原会话。仅按本机已授权规则执行，需要额外授权的操作须在本机处理。请先退出占用该会话的终端。'
    : agent === 'codex'
      ? '钉钉可用范围内的成员将共享原会话，任务按 Desktop 当前权限执行，包括完全访问。'
      : '钉钉可用范围内的成员将共享原会话，请核对 Agent 权限。';
const connectionLabels = {
  connected: '已连接',
  disconnected: '正在重连',
  stopped: '连接已停止',
  error: '连接失败',
};

export function RobotConnection({ status }: { status: BridgeStatus['robots'][number]['status'] }) {
  return (
    <span className="status" data-state={status}>
      钉钉{connectionLabels[status]}
    </span>
  );
}

export function Modal({
  title,
  close,
  busy,
  children,
}: {
  title: string;
  close(): void;
  busy?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus();
    return () => {
      dialog.close();
      if (document.activeElement === document.body) {
        document.querySelector<HTMLElement>('.agents [aria-current=true]')?.focus();
      }
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={event => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <header className="spread">
        <h2>{title}</h2>
        <button
          type="button"
          className="icon text-button"
          aria-label="关闭"
          disabled={busy}
          onClick={close}
        >
          <Icon name="x" />
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function Search({
  label,
  value,
  change,
}: {
  label: string;
  value: string;
  change(value: string): void;
}) {
  return (
    <label className="filter">
      <Icon name="search" />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={event => change(event.target.value)}
      />
    </label>
  );
}

export function duplicates(values: string[]) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return repeated;
}

export function DirectoryRow({
  name,
  id,
  duplicate,
  current,
  boundTo,
  select,
}: {
  name: string;
  id: string;
  duplicate: boolean;
  current: boolean;
  boundTo?: string;
  select(id: string): void;
}) {
  const label =
    name + (duplicate ? ' · ' + id : '') + (boundTo ? '，已绑定 ' + boundTo : '，未绑定');
  return (
    <button
      className="item"
      aria-current={current}
      aria-label={label}
      title={label}
      onClick={() => select(id)}
    >
      <span className="truncate">{name}</span>
      {duplicate && <small>{id.slice(-6)}</small>}
      {boundTo && <Icon name="link-2" />}
    </button>
  );
}
