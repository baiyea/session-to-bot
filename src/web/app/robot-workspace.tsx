import claudeIcon from './claude.png';
import type { BridgeStatus, SessionBinding, WorkspaceSession } from '../../core/models.ts';
import { agentName, agentLabels, DirectoryRow, RobotConnection } from './workspace-ui';
import { sessionTitle } from './session-list';
import { Icon } from './icons';
import dingTalkIcon from './robot-dingtalk.png';
import feishuIcon from './feishu.png';
import codexIcon from './robot-codex.png';

type Robot = BridgeStatus['robots'][number];

export function RobotList({
  robots,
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
  repeatedNames: Set<string>;
  statusError: string;
  query: string;
  robotId: string;
  byRobot: Map<string, SessionBinding>;
  title(id: string, agent: string): string;
  edit(): void;
  select(id: string): void;
}) {
  const matching = robots?.filter(item => item.name.toLowerCase().includes(query)) ?? [];
  return (
    <>
      <section aria-label="钉钉">
        <h3 className="group muted">
          <img src={dingTalkIcon.src} alt="" />
          钉钉
          <button
            className="icon text-button"
            aria-label="添加钉钉机器人"
            title="添加钉钉机器人"
            onClick={() => edit()}
          >
            <Icon name="plus" />
          </button>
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
        {!matching.length && (
          <p className="empty">
            {!robots ? statusError || '正在读取机器人…' : query ? '没有匹配的机器人' : '暂无机器人'}
          </p>
        )}
      </section>
      <section aria-label="飞书">
        <h3 className="group muted">
          <img src={feishuIcon.src} className="feishu" alt="" />
          飞书<small>尚未接入</small>
        </h3>
      </section>
    </>
  );
}

export function RobotDetail({
  selected,
  retryName,
  appId,
  binding,
  session,
  edit,
  open,
  unbind,
}: {
  selected: Robot;
  retryName(): void;
  appId?: string | null;
  binding?: SessionBinding;
  session?: WorkspaceSession;
  edit(robot: Robot): void;
  open(id: string): void;
  unbind(binding: SessionBinding): void;
}) {
  const boundId = binding?.session.sessionId;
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
        <RobotConnection status={selected.status} />
        <div className="robot-actions">
          <button className="text-button" onClick={() => edit(selected)}>
            <Icon name="pencil" />
            编辑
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
            <img src={dingTalkIcon.src} alt="" />
            <div>
              <strong>{selected.name}</strong>
              <small>AppID · {appId === undefined ? '读取中…' : appId || '暂不可用'}</small>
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
