import Module = require('node:module')
import path = require('node:path')

const { dirname, join } = path
const here = dirname(process.execPath)
const application = process.platform === 'darwin' ? join(here, '..', 'Resources', 'app') : join(here, 'app')

// SEA inserts its executable at argv[1]. Restore Node's script argument layout
// for the CLI and children launched via process.execPath, including Codex JS.
process.argv.splice(1, 1)
if (!process.argv[1] || process.argv[1].startsWith('-psn_')) {
  process.argv[1] = join(application, 'dist', 'tray', 'main.js')
} else {
  process.argv[1] = path.resolve(process.argv[1])
}
Module.runMain(process.argv[1])
