import { setImmediate } from 'node:timers/promises';
import type { TrayOptions } from '@trayjs/trayjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ControlRequest, ControlResponse } from '../infrastructure/ipc/control-protocol.js';
import { trayMenu } from './menu.js';

const mocks = vi.hoisted(() => ({
  click: (_id: string) => {},
  close: () => {},
  ready: () => {},
  menuRequested: undefined as TrayOptions['onMenuRequested'],
  setMenu: vi.fn(),
  setTooltip: vi.fn(),
  showStartError: vi.fn(),
  ensureDaemon: vi.fn<() => Promise<ControlResponse>>(),
  requestControl: vi.fn<(request: ControlRequest) => Promise<ControlResponse>>(),
  openAdminBrowser: vi.fn(),
  quit: vi.fn(),
}));

vi.mock('@trayjs/trayjs', () => ({
  Tray: class {
    constructor(options: TrayOptions) {
      mocks.click = options.onClicked!;
      mocks.menuRequested = options.onMenuRequested;
    }
    on(event: string, listener: () => void) {
      if (event === 'close') mocks.close = listener;
      if (event === 'ready') mocks.ready = listener;
    }
    setMenu = mocks.setMenu;
    setTooltip = mocks.setTooltip;
    quit() {
      mocks.quit();
      mocks.close();
    }
  },
}));
vi.mock('../infrastructure/ipc/daemon-client.js', () => ({ ensureDaemon: mocks.ensureDaemon }));
vi.mock('../infrastructure/ipc/control-client.js', () => ({
  requestControl: mocks.requestControl,
}));
vi.mock('./browser.js', () => ({
  openAdminBrowser: mocks.openAdminBrowser,
  showStartError: mocks.showStartError,
}));

const success = { ok: true, data: null } as const;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  vi.resetModules();
  vi.resetAllMocks();
  mocks.ensureDaemon.mockResolvedValue(success);
  mocks.requestControl.mockResolvedValue(success);
  await import('./main.js');
});

afterEach(() => {
  mocks.close();
  vi.useRealTimers();
});

it.runIf(process.platform === 'win32')(
  'prepares the first popup and preserves its native handle across unchanged polls',
  async () => {
    mocks.requestControl.mockResolvedValue({ ok: false, code: 'unavailable', message: '' });
    mocks.ready();
    await setImmediate();
    expect(mocks.setMenu).toHaveBeenCalledWith(trayMenu('stopped'));
    expect(mocks.menuRequested).toBeUndefined();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(mocks.setMenu).toHaveBeenCalledTimes(1);

    const stalePoll = Promise.withResolvers<ControlResponse>();
    mocks.requestControl.mockReturnValueOnce(stalePoll.promise);
    await vi.advanceTimersByTimeAsync(4_000);
    mocks.requestControl.mockResolvedValue({ ok: true, data: { state: 'running' } });
    mocks.click('start');
    await setImmediate();
    stalePoll.resolve({ ok: true, data: { state: 'stopped' } });
    await setImmediate();
    expect(mocks.setMenu).toHaveBeenLastCalledWith(trayMenu('running'));
    expect(mocks.showStartError).not.toHaveBeenCalled();
    mocks.requestControl.mockResolvedValue({ ok: false, code: 'unavailable', message: '' });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(mocks.setMenu).toHaveBeenLastCalledWith(trayMenu('stopped'));
  },
);

it.runIf(process.platform === 'win32').each(['daemon', 'bridge'])(
  'shows a %s startup failure and preserves it across polls',
  async stage => {
    const failure =
      stage === 'daemon'
        ? { ok: false as const, code: 'unavailable', message: '后台启动失败' }
        : { ok: false as const, code: 'control_failed', message: '本机控制服务连接中断' };
    mocks.requestControl.mockResolvedValue({ ok: true, data: { state: 'stopped' } });
    if (stage === 'daemon') mocks.ensureDaemon.mockResolvedValueOnce(failure);
    else mocks.requestControl.mockResolvedValueOnce(failure);
    mocks.click('start');
    await setImmediate();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(mocks.showStartError).toHaveBeenCalledExactlyOnceWith(failure.message, failure.code);
    expect(mocks.setTooltip).toHaveBeenLastCalledWith(expect.stringContaining(failure.message));
    mocks.requestControl.mockResolvedValue({ ok: true, data: { state: 'running' } });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(mocks.setTooltip).toHaveBeenLastCalledWith(expect.stringContaining('运行中'));
  },
);

it.each(['web', 'start'])(
  'waits for daemon startup before shutting down after %s',
  async action => {
    const startup = Promise.withResolvers<ControlResponse>();
    mocks.ensureDaemon.mockReturnValueOnce(startup.promise);

    mocks.click(action);
    expect(mocks.ensureDaemon).toHaveBeenCalledOnce();
    mocks.click('quit');
    const requestsBeforeStartup = mocks.requestControl.mock.calls.slice();

    startup.resolve(success);
    await setImmediate();

    expect(requestsBeforeStartup).toEqual([]);
    expect(mocks.requestControl.mock.calls).toEqual([[{ command: 'shutdown' }]]);
    expect(mocks.openAdminBrowser).not.toHaveBeenCalled();
    expect(mocks.quit).toHaveBeenCalledOnce();
  },
);

it('does not open a browser if the management URL arrives after quit', async () => {
  const management = Promise.withResolvers<ControlResponse>();
  mocks.requestControl.mockReturnValueOnce(management.promise);

  mocks.click('web');
  await setImmediate();
  expect(mocks.requestControl).toHaveBeenCalledWith({ command: 'openWeb' });

  mocks.click('quit');
  management.resolve({ ok: true, data: { url: 'http://127.0.0.1:30991/' } });
  await setImmediate();

  expect(mocks.requestControl).toHaveBeenCalledWith({ command: 'shutdown' });
  expect(mocks.quit).toHaveBeenCalledOnce();
  expect(mocks.openAdminBrowser).not.toHaveBeenCalled();
});
