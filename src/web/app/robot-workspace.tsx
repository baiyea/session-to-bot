import claudeIcon from './claude.png';
import type { BridgeStatus, SessionBinding, WorkspaceSession } from '../../core/models.ts';
import {
  channelName,
  channelIcon,
  legacyChannels,
  feishuSetup,
  agentName,
  agentLabels,
  DirectoryRow,
  RobotConnection,
} from './workspace-ui';
import { sessionTitle } from './session-list';
import { Icon } from './icons';
import codexIcon from './robot-codex.png';

type Robot = BridgeStatus['robots'][number];

export function RobotList({
  robots,
  channels = legacyChannels,
  repeatedNames,
  statusError,
  query,
  robotId,
  byRobot,
  title,
  edit,
  select,
}: {
  robots?: Robot[];
  channels?: BridgeStatus['channels'];
  repeatedNames: Set<string>;
  statusError: string;
  query: string;
  robotId: string;
  byRobot: Map<string, SessionBinding>;
  title(id: string, agent: string): string;
  edit(channel: string): void;
  select(id: string): void;
}) {
  const groups = ['dingtalk', 'feishu'];
  if (channels.some(c => c.id === 'weixin') || robots?.some(r => r.channelId === 'weixin'))
    groups.push('weixin');
  return groups.map(channel => {
    const name = channelName(channel);
    const enabled = channels.some(item => item.id === channel);
    const matching =
      robots?.filter(
        item =>
          (item.channelId ?? 'dingtalk') === channel && item.name.toLowerCase().includes(query),
      ) ?? [];
    return (
      <section key={channel} aria-label={name}>
        <h3 className="group muted">
          <img src={channelIcon(channel)} className={channel} alt="" />
          {name}
          {enabled ? (
            <button
              className="icon text-button"
              aria-label={`添加${name}机器人`}
              title={`添加${name}机器人`}
              disabled={!robots || !!statusError}
              onClick={() => edit(channel)}
            >
              <Icon name="plus" />
            </button>
          ) : (
            <small>{channel === 'weixin' ? '未启用' : '尚未接入'}</small>
          )}
        </h3>
        {matching.map(item => {
          const link = byRobot.get(item.id);
          return (
            <DirectoryRow
              key={item.id}
              id={item.id}
              name={item.name}
              duplicate={repeatedNames.has(item.name)}
              current={item.id === robotId}
              boundTo={link && title(link.session.sessionId, link.session.agent)}
              select={select}
            />
          );
        })}
        {enabled && !matching.length && (
          <p className="empty">
            {!robots ? statusError || '正在读取机器人…' : query ? '没有匹配的机器人' : '暂无机器人'}
          </p>
        )}
      </section>
    );
  });
}

export function RobotDetail({
  selected,
  editable = true,
  retryName,
  appId,
  binding,
  session,
  edit,
  open,
  unbind,
}: {
  selected: Robot;
  editable?: boolean;
  retryName(): void;
  appId?: string | null;
  binding?: SessionBinding;
  session?: WorkspaceSession;
  edit(robot: Robot): void;
  open(id: string): void;
  unbind(binding: SessionBinding): void;
}) {
  const boundId = binding?.session.sessionId;
  const weixin = selected.channelId === 'weixin';
  return (
    <>
      <header className="detail-heading">
        <h1>{selected.name}</h1>
      </header>
      {selected.nameError && (
        <p className="inline-error" role="status">
          未能获取机器人名称。{selected.nameError}{' '}
          <button className="text-button" onClick={retryName}>
            重试
          </button>
        </p>
      )}
      <div className="context">
        {boundId && (
          <button className="secondary" onClick={() => open(boundId)}>
            <Icon name="link-2" />
            查看会话
          </button>
        )}
        <RobotConnection channel={selected.channelId} status={selected.status} />
        <div className="robot-actions">
          <button className="text-button" disabled={!editable} onClick={() => edit(selected)}>
            <Icon name="pencil" />
            {weixin ? '重新扫码授权' : '编辑'}
          </button>

          {binding && (
            <button className="text-button warn" onClick={() => unbind(binding)}>
              解除绑定
            </button>
          )}
        </div>
      </div>
      <section className="detail-body" aria-labelledby="binding-title">
        <h3 id="binding-title">绑定详情</h3>
        <div className="pair" aria-live="polite">
          <div className="endpoint">
            <img src={channelIcon(selected.channelId)} alt={channelName(selected.channelId)} />
            <div>
              <strong>{selected.name}</strong>
              <small>
                {weixin ? '身份指纹' : 'AppID'} ·{' '}
                {appId === undefined ? '读取中…' : appId || '暂不可用'}
              </small>
            </div>
          </div>
          <div className="joint" data-bound={!!binding}>
            <Icon name={binding ? 'link-2' : 'unlink'} />
            <small>{binding ? '已绑定' : '未绑定'}</small>
          </div>
          <div className="endpoint">
            <img
              src={binding?.session.agent === 'claude' ? claudeIcon.src : codexIcon.src}
              alt=""
            />
            <div>
              <strong>{session ? sessionTitle(session) : (boundId ?? '暂无会话')}</strong>
              <small>{agentName(binding?.session.agent ?? 'codex')} 会话</small>
            </div>
          </div>
        </div>
        {selected.channelId === 'feishu' && <p className="muted">{feishuSetup}</p>}
        {weixin && (
          <p className="muted">
            {!editable
              ? '微信通道未启用，原有绑定和消息仍保留。'
              : selected.status === 'error'
                ? '如授权已过期，请使用原账号重新扫码授权。'
                : '仅支持本人微信文字单聊。超过 24 小时的回复窗口后，确定未提交的分段会等本人再次发消息时补发。'}
          </p>
        )}
        {binding && boundId ? (
          <dl>
            <dt>{agentName(binding?.session.agent ?? 'codex')} 会话状态</dt>
            <dd>{agentLabels[session?.availability ?? 'unknown']}</dd>
            <dt>项目目录</dt>
            <dd>
              <code>{binding.session.cwd}</code>
            </dd>
            <dt>会话 ID</dt>
            <dd>
              <code>{boundId}</code>
            </dd>
          </dl>
        ) : (
          <p className="empty">请在左栏打开 Codex 或 Claude Code，从中栏选中会话后绑定机器人。</p>
        )}
      </section>
    </>
  );
}
