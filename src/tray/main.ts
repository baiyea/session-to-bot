import { fileURLToPath } from 'node:url'
import { Tray } from '@trayjs/trayjs'
import { openAdminBrowser } from './browser.js'
import { requestControl } from '../infrastructure/ipc/control-client.js'
import { ensureDaemon } from '../infrastructure/ipc/daemon-client.js'
import type { BridgeStatus } from '../core/models.js'
import { trayMenu } from './menu.js'

let quitting = false
let starting: ReturnType<typeof ensureDaemon> | undefined
const tray = new Tray({
  icon: {
    png: fileURLToPath(new URL('./assets/tray.png', import.meta.url)),
    ico: fileURLToPath(new URL('./assets/tray.ico', import.meta.url)),
  },
  tooltip: 'Session to Bot',
  onMenuRequested: async () => {
    const result = await requestControl({ command: 'status' })
    return trayMenu(result.ok ? (result.data as BridgeStatus).state : result.code === 'unavailable' ? 'stopped' : 'error')
  },
  onClicked: id => {
    void click(id).catch(() => tray.setTooltip('Session to Bot · 操作失败'))
  },
})

async function click(id: string) {
  if (quitting) return
  if (id === 'quit') {
    quitting = true
    await starting?.catch(() => {})
    await requestControl({ command: 'shutdown' })
    tray.quit()
    return
  }
  if (id !== 'web' && id !== 'start' && id !== 'stop') return
  if (id !== 'stop') {
    const started = await (starting ??= ensureDaemon().finally(() => { starting = undefined }))
    if (quitting) return
    if (!started.ok) { tray.setTooltip(started.message); return }
  }
  const response = await requestControl({ command: id === 'web' ? 'openWeb' : id })
  if (quitting) return
  if (!response.ok) { tray.setTooltip(response.message); return }
  if (id === 'web') {
    await openAdminBrowser((response.data as { url: string }).url)
  }
}

tray.on('error', () => { process.exitCode = 1 })
tray.on('close', () => { clearInterval(refresh) })
const refresh = setInterval(() => {
  if (quitting) return
  void requestControl({ command: 'status' }).then(result => {
    if (!result.ok) return
    const title = trayMenu((result.data as BridgeStatus).state)[0].title
    tray.setTooltip('Session to Bot · ' + title)
  }).catch(() => {})
}, 4_000)
refresh.unref()
