import { projectLabels } from './projects';
import { expect, it, vi } from 'vitest';
import { call, historyRequest } from './requests';
it('limits previews and conversations to the selected binding and keeps an explicit archive', () => {
  expect(historyRequest('r', 'binding', undefined, 4).data).toEqual({
    robotId: 'r',
    bindingId: 'binding',
    limit: 4,
  });
  expect(historyRequest('r', 'new').data.bindingId).toBe('new');
  expect(historyRequest('r').data.bindingId).toBeUndefined();
});

it('uses the shortest distinct path for project groups across platforms', () => {
  const paths = ['/a/dev/tool', '/b/dev/tool', 'C:\\work\\other', '/c/demo', '/c/demo', ''];
  expect([...projectLabels(paths).values()]).toEqual([
    'a/dev/tool',
    'b/dev/tool',
    'other',
    'demo',
    '无项目目录',
  ]);
});

it('does not expose exception text or retry writes with unknown results', async () => {
  const fetch = vi.fn().mockRejectedValue(Error('private network detail'));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('sessionStorage', { getItem: () => null });
  try {
    await expect(
      call({ command: 'channel.unbind', data: { robotId: 'r', bindingId: 'b' } }),
    ).rejects.toMatchObject({
      code: 'network_error',
      message: '未能确认本机后台的响应，请刷新后核对。',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
