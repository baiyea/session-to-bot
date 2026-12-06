import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ControlRequest, ControlResponse } from '../infrastructure/ipc/control-protocol.js'

const mocks = vi.hoisted(() => ({
  click: (_id: string) => {},
  close: () => {},
  ensureDaemon: vi.fn<() => Promise<ControlResponse>>(),
  requestControl: vi.fn<(request: ControlRequest) => Promise<ControlResponse>>(),
  openAdminBrowser: vi.fn(),
  quit: vi.fn(),
}))

vi.mock('@trayjs/trayjs', () => ({
  Tray: class {
    constructor({ onClicked }: { onClicked: (id: string) => void }) { mocks.click = onClicked }
    on(event: string, listener: () => void) { if (event === 'close') mocks.close = listener }
    setTooltip() {}
    quit() { mocks.quit(); mocks.close() }
  },
}))
vi.mock('../infrastructure/ipc/daemon-client.js', () => ({ ensureDaemon: mocks.ensureDaemon }))
vi.mock('../infrastructure/ipc/control-client.js', () => ({ requestControl: mocks.requestControl }))
vi.mock('./browser.js', () => ({ openAdminBrowser: mocks.openAdminBrowser }))

const success = { ok: true, data: null } as const

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  mocks.ensureDaemon.mockResolvedValue(success)
  mocks.requestControl.mockResolvedValue(success)
  await import('./main.js')
})

afterEach(() => mocks.close())

it.each(['web', 'start'])('waits for daemon startup before shutting down after %s', async action => {
  const startup = Promise.withResolvers<ControlResponse>()
  mocks.ensureDaemon.mockReturnValueOnce(startup.promise)

  mocks.click(action)
  expect(mocks.ensureDaemon).toHaveBeenCalledOnce()
  mocks.click('quit')
  const requestsBeforeStartup = mocks.requestControl.mock.calls.slice()

  startup.resolve(success)
  await setImmediate()

  expect(requestsBeforeStartup).toEqual([])
  expect(mocks.requestControl.mock.calls).toEqual([[{ command: 'shutdown' }]])
  expect(mocks.openAdminBrowser).not.toHaveBeenCalled()
  expect(mocks.quit).toHaveBeenCalledOnce()
})

it('does not open a browser if the management URL arrives after quit', async () => {
  const management = Promise.withResolvers<ControlResponse>()
  mocks.requestControl.mockReturnValueOnce(management.promise)

  mocks.click('web')
  await setImmediate()
  expect(mocks.requestControl).toHaveBeenCalledWith({ command: 'openWeb' })

  mocks.click('quit')
  management.resolve({ ok: true, data: { url: 'http://127.0.0.1:30991/' } })
  await setImmediate()

  expect(mocks.requestControl).toHaveBeenCalledWith({ command: 'shutdown' })
  expect(mocks.quit).toHaveBeenCalledOnce()
  expect(mocks.openAdminBrowser).not.toHaveBeenCalled()
})
