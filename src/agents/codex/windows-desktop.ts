import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { SessionRef } from '../../core/models.js';
import { joinNative, nativePath } from '../../lib/path.js';

const exec = promisify(execFile);
export type DesktopWriter = { executable: string; identity: string } | 'not_loaded' | 'unsupported';

// Listing needs one verified process per image. Never reuse this check for a lock holder.
export const listImages = String.raw`
$verified = @{}
foreach ($candidate in (Get-Process -Name codex -ErrorAction SilentlyContinue)) {
    try {
        if ($verified.ContainsKey($candidate.MainModule.FileName)) { continue }
        $image = Inspect $candidate
        $verified[$image.executable] = $image
    } catch { }
}
if ($verified.Count -ne 1) { 'null' } else { $verified.Values | ConvertTo-Json -Compress }
`;

// Restart Manager returns both PID and creation time. Never stop or restart registered processes.
// Keep the probe inline so the Windows SEA needs no extra files or PowerShell 7 installation.
const probe = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($env:STB_WRITER_LOCK -and !(Test-Path -LiteralPath $env:STB_WRITER_LOCK -PathType Leaf)) { 'null'; exit }
Add-Type @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class Writer {
    [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)]
    static extern int RmStartSession(out uint session, int flags, StringBuilder key);
    [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)]
    static extern int RmRegisterResources(uint session, uint count, string[] files, uint apps, IntPtr processes, uint services, IntPtr names);
    [DllImport("rstrtmgr.dll")]
    static extern int RmGetList(uint session, out uint needed, ref uint count, IntPtr list, ref uint reasons);
    [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern int GetPackageFullName(IntPtr process, ref int length, StringBuilder name);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern int GetPackagePathByFullName(string name, ref int length, StringBuilder path);
    static void Check(int error) {
        if (error != 0) throw new System.ComponentModel.Win32Exception(error);
    }
    public static string Package(Process p) {
        int length = 256;
        var name = new StringBuilder(length);
        Check(GetPackageFullName(p.Handle, ref length, name));
        length = 32768;
        var path = new StringBuilder(length);
        Check(GetPackagePathByFullName(name.ToString(), ref length, path));
        if (!p.MainModule.FileName.StartsWith(path.ToString() + "\\", StringComparison.OrdinalIgnoreCase))
            throw new Exception("Image outside package");
        return name.ToString();
    }
    public static Process Find(string path) {
        uint session, needed, count = 1, reasons = 0;
        Check(RmStartSession(out session, 0, new StringBuilder(33)));
        // One RM_PROCESS_INFO (668 bytes). More than one returns ERROR_MORE_DATA.
        var buffer = Marshal.AllocHGlobal(668);
        try {
            Check(RmRegisterResources(session, 1, new[]{path}, 0, IntPtr.Zero, 0, IntPtr.Zero));
            Check(RmGetList(session, out needed, ref count, buffer, ref reasons));
            if (count == 0) return null;
            var p = Process.GetProcessById(Marshal.ReadInt32(buffer));
            if (p.StartTime.ToFileTimeUtc() != Marshal.ReadInt64(buffer, 4)) throw new Exception("PID reused");
            return p;
        } finally { Marshal.FreeHGlobal(buffer); RmEndSession(session); }
    }
}
'@
function Inspect($writer) {
$package = [Writer]::Package($writer)
if ($writer.ProcessName -ne 'codex' -or $package -notmatch '^OpenAI\.Codex_[^_]+_[^_]+_[^_]*_2p2nqsd0c76g0$') { throw 'Unknown Desktop package' }
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$child = Get-CimInstance Win32_Process -Filter "ProcessId=$($writer.Id)"
if ($child.CommandLine -notmatch '\sapp-server(\s|$)') { throw 'Not an app server' }
$parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($child.ParentProcessId)"
foreach ($row in @($child, $parent)) {
    if ((Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid).Sid -ne $user) { throw 'Different user' }
}
$desktop = [Diagnostics.Process]::GetProcessById($parent.ProcessId)
if ($desktop.ProcessName -notin 'ChatGPT','Codex' -or
    [Writer]::Package($desktop) -ne $package -or $desktop.StartTime -gt $writer.StartTime -or
    $writer.HasExited -or $desktop.HasExited) { throw 'Desktop process changed' }
@{
    executable = $writer.MainModule.FileName
    identity = "$package/$($desktop.Id)/$($desktop.StartTime.Ticks)/$($writer.Id)/$($writer.StartTime.Ticks)"
}
}
if ($env:STB_WRITER_LOCK) {
    $writer = [Writer]::Find($env:STB_WRITER_LOCK)
    if (!$writer) { 'null'; exit }
    Inspect $writer | ConvertTo-Json -Compress
} else {
    ${listImages}
}
`;

export async function windowsDesktopWriter(
  session: SessionRef | undefined,
  signal: AbortSignal,
): Promise<DesktopWriter> {
  if (
    process.platform !== 'win32' ||
    (session && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(session.sessionId))
  )
    return 'unsupported';
  try {
    const home = process.env.CODEX_HOME
      ? nativePath(process.env.CODEX_HOME)
      : joinNative(nativePath(homedir()), '.codex');
    const lock = session
      ? joinNative(home, 'thread-writer-locks', session.sessionId + '.lock')
      : '';
    const shell = joinNative(
      nativePath(process.env.SystemRoot ?? ''),
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    const { stdout } = await exec(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(probe, 'utf16le').toString('base64'),
      ],
      {
        windowsHide: true,
        signal,
        timeout: 8_000,
        env: { ...process.env, STB_WRITER_LOCK: lock },
      },
    );
    const writer = JSON.parse(stdout.trim());
    if (writer === null) return 'not_loaded';
    if (typeof writer.identity !== 'string' || !writer.identity) return 'unsupported';
    return { executable: nativePath(writer.executable), identity: writer.identity };
  } catch {
    return 'unsupported';
  }
}
