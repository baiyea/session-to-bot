import { RobotDetail, RobotList } from './robot-workspace';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { WorkspaceSession } from '../../core/models';
import { SessionList } from './session-list';

const noop = () => {};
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
