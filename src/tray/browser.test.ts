import { expect, it } from 'vitest'
import { browserCommand } from './browser.js'

it('uses the system default browser with a hidden Windows launcher', () => {
  const launch = browserCommand('http://127.0.0.1:30991/#bootstrap=sample', 'win32')
  expect(launch.executable).toMatch(/powershell\.exe$/i)
  expect(launch.windowsHide).toBe(true)
  expect(Buffer.from(launch.args.at(-1)!, 'base64').toString('utf16le')).toContain("Start-Process -FilePath 'http://127.0.0.1:30991/#bootstrap=sample'")
  expect(() => browserCommand('https://outside.example', 'darwin')).toThrow('管理后台地址无效')
})
