import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'

export function browserCommand(input: string, platform = process.platform) {
  const url = new URL(input)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password) throw new Error('管理后台地址无效')
  if (platform === 'win32') {
    const command = "Start-Process -FilePath '" + url.href.replaceAll("'", "''") + "'"
    return {
      executable: win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')],
      windowsHide: true,
    }
  }
  return { executable: '/usr/bin/open', args: [url.href], windowsHide: true }
}

export async function openAdminBrowser(url: string) {
  const command = browserCommand(url)
  await promisify(execFile)(command.executable, command.args, { windowsHide: command.windowsHide, timeout: 8_000 })
}
