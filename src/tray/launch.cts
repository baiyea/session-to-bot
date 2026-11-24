import childProcess = require('node:child_process')
import path = require('node:path')

const { spawn } = childProcess
const { dirname, join } = path

const here = dirname(process.execPath)
const application = process.platform === 'darwin' ? join(here, '..', 'Resources', 'app') : join(here, 'app')
const node = join(application, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node')
const tray = spawn(node, [join(application, 'dist', 'tray', 'main.js')], {
  windowsHide: true, stdio: 'ignore',
})
tray.once('error', () => { process.exitCode = 1 })
tray.once('exit', code => { process.exitCode = code ?? 1 })
