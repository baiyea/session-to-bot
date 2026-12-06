import { RobotDetail, RobotList } from './robot-workspace';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { WorkspaceSession } from '../../core/models';
import { SessionList } from './session-list';
import { Message } from './session-workspace';
import { bridgeStartLabel, CreateButtons, permissions } from './workspace-ui';

const noop = () => {};
it('distinguishes submission, pending resumption and unknown results without implying phone delivery', () => {
  expect(Message).toBeDefined();
  for (const [deliveryState, label] of [
    ['submitted', '已提交'],
    ['waiting', '待补发'],
    ['unknown', '结果未知，不重发'],
    ['cancelled', '已取消'],
    ['pending', '待提交'],
  ] as const) {
    const html = renderToStaticMarkup(
      createElement(Message, {
        platform: 'codex',
        channel: 'weixin',
        robotName: '助手',
        message: {
          id: 1,
          direction: 'out',
          speaker: '助手',
          chatName: '本人',
          occurredAt: Date.now(),
          text: '此段正文',
          origin: 'agent',
          deliveryState,
        },
      }),
    );
    expect(html).toContain(label);
    expect(html).toContain('此段正文');
    expect(html).not.toContain('已送达');
  }
});
const session = (sessionId: string, cwd: string, title = '检查'): WorkspaceSession => ({
  sessionId,
  cwd,
  title,
  agent: 'codex',
});

function directory(sessions: WorkspaceSession[], query = '') {
  return renderToStaticMarkup(
    createElement(SessionList, {
      sessions,
      query,
      selected: 'a',
      owners: new Map([['a', '助手']]),
      select: noop,
    }),
  );
}

it('disambiguates project names with the shortest distinct path, even while filtering', () => {
  const sessions = [session('a', '/src/one/app'), session('b', 'C:\\work\\two\\app')];
  expect(directory(sessions, 'one')).toContain('one/app</');
  expect(directory(sessions)).not.toContain('>/src/one/app</');
  expect(directory(sessions)).toContain('>two/app</');
});

it('distinguishes duplicate session titles by ID and preserves binding labels', () => {
  const html = directory([session('a', '/work'), session('b', '/work')]);
  expect(html).toContain('aria-label="检查 · a，已绑定 助手"');
  expect(html).toContain('aria-label="检查 · b，未绑定"');
  expect(html).toContain('aria-current="true"');
});

it('handles missing directory, blank title, mixed case and empty results', () => {
  const sessions = [session('AbC', '', '  ')];
  expect(directory(sessions, 'abc')).toContain('无项目目录');
  expect(directory(sessions)).toContain('AbC，未绑定');
  expect(directory(sessions, 'missing')).toContain('没有匹配的会话');
  expect(directory([])).toContain('暂无可选会话');
});

const robot = { id: 'r1', name: '助手', status: 'disconnected' } as const;
it('only exposes Weixin when enabled and explains account scope and reauthorization', () => {
  const selected = { ...robot, channelId: 'weixin', status: 'error' as const };
  const list = (enabled: boolean) =>
    renderToStaticMarkup(
      createElement(RobotList, {
        robots: [selected],
        channels: enabled ? [...channels, { id: 'weixin', setup: 'qr' }] : channels,
        repeatedNames: new Set<string>(),
        statusError: '',
        query: '',
        robotId: '',
        byRobot: new Map(),
        title: () => '',
        edit: noop,
        select: noop,
      }),
    );
  expect(list(false)).not.toContain('添加微信机器人');
  expect(list(true)).toContain('添加微信机器人');
  const html = renderToStaticMarkup(
    createElement(RobotDetail, {
      selected,
      edit: noop,
      open: noop,
      unbind: noop,
      retryName: noop,
    }),
  );
  expect(html).toContain('重新扫码授权');
  expect(html).toContain('身份指纹');
  expect(permissions('codex', 'weixin')).toContain('本人');
  expect(permissions('claude', 'weixin')).not.toContain('共享');
});
const feishu = { ...robot, id: 'r2', channelId: 'feishu', name: '飞书助手' };
const channels = [
  { id: 'dingtalk', setup: 'qr' as const },
  { id: 'feishu', setup: 'qr' as const },
];

it('keeps legacy robots in DingTalk and filters each enabled channel independently', () => {
  const list = (query: string) =>
    renderToStaticMarkup(
      createElement(RobotList, {
        robots: [feishu, robot],
        channels,
        repeatedNames: new Set<string>(),
        statusError: '',
        query,
        robotId: robot.id,
        byRobot: new Map(),
        title: () => '',
        edit: noop,
        select: noop,
      }),
    );
  const html = list('');
  expect(html).toContain('添加飞书机器人');
  expect(html.indexOf('助手，未绑定')).toBeLessThan(html.indexOf('添加飞书机器人'));
  expect(html.indexOf('飞书助手，未绑定')).toBeGreaterThan(html.indexOf('添加飞书机器人'));
  expect(list('飞书')).toContain('没有匹配的机器人');
});

it('offers session creation per channel and only resumes the channel of a pending invitation', () => {
  const buttons = (pending?: string) =>
    renderToStaticMarkup(createElement(CreateButtons, { channels, pending, create: noop }));
  expect(buttons()).toContain('创建飞书机器人');
  expect(buttons()).toContain('创建钉钉机器人');
  expect(buttons('feishu')).toContain('继续飞书授权');
  expect(buttons('feishu')).not.toContain('创建钉钉机器人');
});

it('shows Feishu status and explains visibility and local permissions for both agents', () => {
  expect(
    renderToStaticMarkup(
      createElement(RobotDetail, {
        selected: feishu,
        edit: noop,
        open: noop,
        unbind: noop,
        retryName: noop,
      }),
    ),
  ).toContain('飞书正在重连');
  for (const agent of ['codex', 'claude']) {
    const warning = permissions(agent, 'feishu');
    expect(warning).toContain('飞书');
    expect(warning).toContain('群成员可见');
    expect(warning).toContain('共享');
    expect(warning).toContain(agent === 'codex' ? 'Desktop' : '本机已授权');
  }
});
const binding = {
  robotId: 'r1',
  id: 'link',
  executionMode: 'desktop-queue',
  executionRevision: 1,
  session: session('a', '/work'),
} as const;

it('uses the same row for robots, distinguishes duplicate names and orders the platforms', () => {
  const html = renderToStaticMarkup(
    createElement(RobotList, {
      repeatedNames: new Set(['助手']),
      robots: [robot, { ...robot, id: 'r2' }],
      statusError: '',
      query: '',
      robotId: robot.id,
      byRobot: new Map([[robot.id, binding]]),
      title: () => '检查',
      edit: noop,
      select: noop,
    }),
  );
  expect(html.indexOf('钉钉')).toBeLessThan(html.indexOf('飞书'));
  expect(html).toContain('尚未接入');
  expect(html).toContain('aria-label="助手 · r1，已绑定 检查"');
  expect(html).toContain('aria-label="助手 · r2，未绑定"');
});

it('shows connection independently and only offers binding removal on robot detail', () => {
  const props = { selected: robot, edit: noop, open: noop, unbind: noop, retryName: noop };
  const linked = renderToStaticMarkup(createElement(RobotDetail, { ...props, binding }));
  const failed = renderToStaticMarkup(
    createElement(RobotDetail, {
      ...props,
      selected: { ...robot, nameError: '请核对组织（40000）' },
    }),
  );
  expect(failed).toContain('请核对组织（40000）');
  expect(failed).toContain('重试');
  expect(linked).not.toContain('重试');
  for (const [status, label] of [
    ['connected', '钉钉已连接'],
    ['disconnected', '钉钉正在重连'],
    ['stopped', '钉钉连接已停止'],
    ['error', '钉钉连接失败'],
  ] as const) {
    const html = renderToStaticMarkup(
      createElement(RobotDetail, { ...props, selected: { ...robot, status }, binding }),
    );
    expect(html).toContain(label);
    expect(html).toContain('data-bound="true"');
  }
  expect(linked).toContain('查看会话');
  expect(linked).toContain('解除绑定');
  expect(linked).not.toContain('桌面共享');
  expect(linked).toContain('Codex 会话状态');
  expect(linked).not.toContain('更换会话');
  const free = renderToStaticMarkup(createElement(RobotDetail, props));
  expect(free).toContain('从中栏选中会话');
  expect(free).not.toMatch(/查看会话|解除绑定|确认绑定/);
});

it('offers start as a retry only when some connections failed while running', () => {
  const failed = { ...feishu, status: 'error' as const };
  expect(bridgeStartLabel({ state: 'running', robots: [robot, failed] })).toBe('重试失败的连接');
  expect(bridgeStartLabel({ state: 'running', robots: [robot] })).toBeUndefined();
  expect(bridgeStartLabel({ state: 'stopped', robots: [failed] })).toBe('启动桥接');
  expect(bridgeStartLabel({ state: 'starting', robots: [failed] })).toBeUndefined();
});
