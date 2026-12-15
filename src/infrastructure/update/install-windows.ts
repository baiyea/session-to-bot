import { execFile, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { joinNative, nativePath, type NativePath } from '../../lib/path.js';

const exec = promisify(execFile);

export function powershellExecutable() {
  return joinNative(
    nativePath(process.env.SystemRoot || 'C:\\Windows'),
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
}

function scriptArgs(script: string) {
  const preamble = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
`;
  return [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from(preamble + script, 'utf16le').toString('base64'),
  ];
}

export async function powershell(
  script: string,
  env: Record<string, string> = {},
  timeout = 30_000,
) {
  const { stdout } = await exec(powershellExecutable(), scriptArgs(script), {
    env: { ...process.env, ...env },
    windowsHide: true,
    timeout,
    maxBuffer: 1024 * 1024,
  });
  return stdout.trim();
}

export async function withSetupLease<T>(token: string, work: () => Promise<T>) {
  // The Windows kernel owns the lease. EOF releases the helper's handle after a crash.
  const script = `
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $name = 'Global\\dev.session-to-bot.desktop.Install.' + $sid
    $created = $false
    $lease = [Threading.EventWaitHandle]::new(
      $false, [Threading.EventResetMode]::ManualReset, $name, [ref]$created)
    try {
      if (!$created) { [Console]::WriteLine('busy'); return }
      $permit = [Threading.EventWaitHandle]::new(
        $true, [Threading.EventResetMode]::AutoReset,
        $name + '.setup.' + $env:STB_SETUP_LEASE, [ref]$created)
      try {
        if (!$created) { throw 'Duplicate Setup permit' }
        [Console]::WriteLine('ready')
        [void][Console]::ReadLine()
      } finally { $permit.Dispose() }
    } finally { $lease.Dispose() }
  `;
  const holder = spawn(powershellExecutable(), scriptArgs(script), {
    env: { ...process.env, STB_SETUP_LEASE: token },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  holder.on('error', () => {});
  holder.stdin.on('error', () => {});
  const exited = once(holder, 'close')
    .then(() => '')
    .catch(() => '');
  const stdout = createInterface({ input: holder.stdout });
  let ready = false;
  try {
    const [status] = await Promise.race([
      once(stdout, 'line'),
      exited.then(() => []),
      delay(10_000, [], { ref: false }),
    ]);
    if (status === 'busy') throw new Error('另一个 SessionToBot 安装、卸载或更新正在运行');
    if (status !== 'ready') throw new Error('无法取得 Windows 安装锁');
    ready = true;
    return await work();
  } finally {
    stdout.close();
    holder.stdin.end();
    if (!ready) holder.kill();
    await exited;
  }
}

export function moveWithWriteThrough(source: NativePath, target: NativePath, replace: boolean) {
  const script = `
    Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class UpdateFile {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool MoveFileEx(string source, string target, int flags);
}
'@
    if (-not [UpdateFile]::MoveFileEx($env:STB_SOURCE, $env:STB_TARGET, ${replace ? '9' : '8'})) {
      throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
    }
  `;
  const result = spawnSync(powershellExecutable(), scriptArgs(script), {
    env: { ...process.env, STB_SOURCE: source, STB_TARGET: target },
    windowsHide: true,
    encoding: 'utf8',
    timeout: 15_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error('Windows 无法持久移动更新文件：' + target + '\n' + result.stderr.trim());
}
