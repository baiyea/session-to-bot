import { spawnSync } from 'node:child_process';
import { existsSync } from '../../lib/fs.js';
import { joinNative, nativePath } from '../../lib/path.js';
import { homedir } from 'node:os';
import { win32 } from 'node:path';

export const macDesktopCodex =
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

export function windowsCodex(
  locations: string[],
  exists = (candidate: string) => existsSync(nativePath(candidate)),
) {
  for (const location of locations) {
    const name = win32.basename(location).toLowerCase();
    if (name === 'codex.exe' && exists(location)) return location;
    if (name === 'codex.cmd') {
      const script = win32.join(
        win32.dirname(location),
        'node_modules',
        '@openai',
        'codex',
        'bin',
        'codex.js',
      );
      if (exists(script)) return script;
    }
  }
}

export function codexExecutable() {
  if (process.env.SESSION_TO_BOT_CODEX) return nativePath(process.env.SESSION_TO_BOT_CODEX);
  if (process.platform === 'win32') {
    const where = spawnSync('where.exe', ['codex'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2_000,
    });
    return (
      windowsCodex(
        (where.stdout ?? '')
          .split(/\r?\n/)
          .map(path => path.trim())
          .filter(Boolean),
      ) ?? 'codex.exe'
    );
  }
  if (process.platform === 'darwin') {
    for (const path of [
      macDesktopCodex,
      joinNative(nativePath(homedir()), '.local', 'bin', 'codex'),
      '/opt/homebrew/bin/codex',
      '/usr/local/bin/codex',
    ]) {
      if (existsSync(nativePath(path))) return path;
    }
  }
  return 'codex';
}
