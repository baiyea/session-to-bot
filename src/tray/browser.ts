import { execFile, spawn } from 'node:child_process';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import { controlPaths } from '../infrastructure/ipc/control-protocol.js';

const powershell = win32.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);

export function showStartError(message: string, code: string) {
  // Pass the diagnostic as data, never as part of the PowerShell script.
  const script =
    "(New-Object -ComObject WScript.Shell).Popup($env:STB_START_ERROR, 60, '启动桥接失败', 0x1030)";
  const detail = [message, '', '错误码 · ' + code, '数据目录 · ' + controlPaths().directory].join(
    '\r\n',
  );
  const popup = spawn(
    powershell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    {
      env: { ...process.env, STB_START_ERROR: detail },
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  // The tray tooltip retains the reason if Windows blocks the dialog.
  popup.on('error', () => {});
  popup.unref();
}

export function browserCommand(input: string, platform = process.platform) {
  const url = new URL(input);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password)
    throw new Error('管理后台地址无效');
  if (platform === 'win32') {
    const command = "Start-Process -FilePath '" + url.href.replaceAll("'", "''") + "'";
    return {
      executable: powershell,
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(command, 'utf16le').toString('base64'),
      ],
      windowsHide: true,
    };
  }
  return { executable: '/usr/bin/open', args: [url.href], windowsHide: true };
}

export async function openAdminBrowser(url: string) {
  const command = browserCommand(url);
  await promisify(execFile)(command.executable, command.args, {
    windowsHide: command.windowsHide,
    timeout: 8_000,
  });
}
