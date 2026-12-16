import { spawn } from 'node:child_process';
import { powershellExecutable } from './install-windows.js';

// Pass diagnostic text as data even when it contains file names or line breaks.
export function showUpdateRecoveryError(message: string) {
  const options = {
    stdio: 'ignore' as const,
    detached: true,
    windowsHide: true,
    env: { ...process.env, STB_UPDATE_NOTICE: message },
  };
  const popup =
    process.platform === 'win32'
      ? spawn(
          powershellExecutable(),
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            "(New-Object -ComObject WScript.Shell).Popup($env:STB_UPDATE_NOTICE, 0, 'SessionToBot 更新恢复', 48)",
          ],
          options,
        )
      : spawn(
          '/usr/bin/osascript',
          [
            '-e',
            'display alert "SessionToBot 更新恢复" message (system attribute "STB_UPDATE_NOTICE") as warning',
          ],
          options,
        );
  popup.on('error', () => {});
  popup.unref();
}
