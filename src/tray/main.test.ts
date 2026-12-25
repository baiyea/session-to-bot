import { setImmediate } from 'node:timers/promises';
import type { TrayOptions } from '@trayjs/trayjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Request as ControlRequest, Response as ControlResponse } from '../core/commands.js';
import { trayMenu } from './menu.js';

const mocks = vi.hoisted(() => ({
  click: (_id: string) => {},
  close: () => {},
  ready: () => {},
  menuRequested: undefined as TrayOptions['onMenuRequested'],
  setMenu: vi.fn(),
  setTooltip: vi.fn(),
  showStartError: vi.fn(),
  requestControl: vi.fn<(request: ControlRequest) => Promise<ControlResponse>>(),
  openAdminBrowser: vi.fn(),
  quit: vi.fn(),
  packaged: false,
  reopen: undefined as (() => void) | undefined,
  unsubscribe: vi.fn(),
}));

vi.mock('node:sea', () => ({ isSea: () => mocks.packaged }));
vi.mock('./mac-reopen.js', () => ({
  listenForReopen(callback: () => void) {
    mocks.reopen = callback;
    return mocks.unsubscribe;
  },
}));
vi.mock('./update/install.js', () => ({
  recoverInstallOnLaunch: () => {
    delete process.env.SESSION_TO_BOT_UPDATE_REOPEN;
    return false;
  },
  isInstallInProgress: () => false,
}));
vi.mock('./update/menu.js', () => ({
  createUpdateMenu: () => ({ start() {}, state: () => ({}), close() {} }),
}));

vi.mock('@trayjs/trayjs', () => ({
  Tray: class {
    constructor(options: TrayOptions) {
      if (mocks.packaged && process.platform === 'darwin')
        expect(mocks.reopen).toBeTypeOf('function');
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
vi.mock('../core/backend/ipc/client.js', () => ({
  requestControl: mocks.requestControl,
  controlPaths: () => ({ directory: process.cwd() }),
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
  mocks.requestControl.mockResolvedValue(success);
  await import('./main.js');
});

afterEach(() => {
  mocks.close();
  mocks.packaged = false;
  mocks.reopen = undefined;
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function launchMac(updating = false) {
  mocks.close();
  vi.resetModules();
  mocks.packaged = true;
  vi.stubEnv('SESSION_TO_BOT_UPDATE_REOPEN', updating ? 'test' : undefined);
  await import('./main.js');
  mocks.ready();
  await setImmediate();
}

it.runIf(process.platform === 'darwin')(
  'starts the bridge and opens the page without waiting for connections, then only opens on reopen',
  async () => {
    const bridge = Promise.withResolvers<ControlResponse>();
    const url = 'http://127.0.0.1:32100/#bootstrap=first';
    mocks.requestControl.mockImplementation(async request =>
      request.command === 'start' ? bridge.promise : { ok: true, data: { url } },
    );
    await launchMac();
    expect(mocks.openAdminBrowser).toHaveBeenCalledExactlyOnceWith(url);
    bridge.resolve(success);
    await setImmediate();
    mocks.reopen!();
    await setImmediate();
    expect(mocks.requestControl.mock.calls.flat()).toEqual([
      { command: 'start' },
      { command: 'web.open' },
      { command: 'web.open' },
    ]);
    expect(mocks.openAdminBrowser).toHaveBeenCalledTimes(2);
    mocks.close();
    expect(mocks.unsubscribe).toHaveBeenCalledOnce();
  },
);

it.runIf(process.platform === 'darwin')(
  'leaves update relaunch idle and allows manual reopen',
  async () => {
    await launchMac(true);
    expect(mocks.requestControl).not.toHaveBeenCalled();
    mocks.reopen!();
    await setImmediate();
    expect(mocks.requestControl).toHaveBeenCalledExactlyOnceWith({ command: 'web.open' });
  },
);

it.runIf(process.platform === 'darwin')(
  'allows retry after automatic browser launch fails',
  async () => {
    mocks.requestControl.mockResolvedValueOnce({
      ok: false,
      code: 'unavailable',
      message: '启动失败',
    });
    mocks.requestControl.mockResolvedValue({ ok: true, data: { url: 'http://127.0.0.1:32100/' } });
    mocks.openAdminBrowser.mockRejectedValueOnce(new Error('failed'));
    await launchMac();
    expect(mocks.openAdminBrowser).toHaveBeenCalledOnce();
    mocks.reopen!();
    await setImmediate();
    expect(mocks.openAdminBrowser).toHaveBeenCalledTimes(2);
  },
);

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
    mocks.requestControl.mockResolvedValue({ ok: true, data: { running: true } });
    mocks.click('start');
    await setImmediate();
    stalePoll.resolve({ ok: true, data: { running: false } });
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
    mocks.requestControl.mockResolvedValue({ ok: true, data: { running: false } });
    if (stage === 'daemon') mocks.requestControl.mockResolvedValueOnce(failure);
    else mocks.requestControl.mockResolvedValueOnce(failure);
    mocks.click('start');
    await setImmediate();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(mocks.showStartError).toHaveBeenCalledExactlyOnceWith(failure.message, failure.code);
    expect(mocks.setTooltip).toHaveBeenLastCalledWith(expect.stringContaining(failure.message));
    mocks.requestControl.mockResolvedValue({ ok: true, data: { running: true } });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(mocks.setTooltip).toHaveBeenLastCalledWith(expect.stringContaining('运行中'));
  },
);

it.each(['web', 'start'])(
  'waits for daemon startup before shutting down after %s',
  async action => {
    const startup = Promise.withResolvers<ControlResponse>();
    mocks.requestControl.mockReturnValueOnce(startup.promise);

    mocks.click(action);
    expect(mocks.requestControl).toHaveBeenCalledOnce();
    mocks.click('quit');
    const requestsBeforeStartup = mocks.requestControl.mock.calls.slice();

    startup.resolve(success);
    await setImmediate();

    expect(requestsBeforeStartup).toHaveLength(1);
    expect(mocks.requestControl.mock.calls.slice(1)).toEqual([[{ command: 'daemon.shutdown' }]]);
    expect(mocks.openAdminBrowser).not.toHaveBeenCalled();
    expect(mocks.quit).toHaveBeenCalledOnce();
  },
);

it('does not open a browser if the management URL arrives after quit', async () => {
  const management = Promise.withResolvers<ControlResponse>();
  mocks.requestControl.mockReturnValueOnce(management.promise);

  mocks.click('web');
  await setImmediate();
  expect(mocks.requestControl).toHaveBeenCalledWith({ command: 'web.open' });

  mocks.click('quit');
  management.resolve({ ok: true, data: { url: 'http://127.0.0.1:30991/' } });
  await setImmediate();

  expect(mocks.requestControl).toHaveBeenCalledWith({ command: 'daemon.shutdown' });
  expect(mocks.quit).toHaveBeenCalledOnce();
  expect(mocks.openAdminBrowser).not.toHaveBeenCalled();
});
