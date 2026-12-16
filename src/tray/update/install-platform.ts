import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { copyTreeSync, mkdirSync, readDirSync, realpathSync, rmSync } from './fs.js';
import {
  isAbsoluteNative,
  isNativeSubPath,
  joinNative,
  nativeName,
  nativeParent,
  nativePath,
  type NativePath,
} from './path.js';
import { powershell } from './install-windows.js';
import type { ReleaseAsset } from './release-index.js';
import {
  atomicFile,
  checkPrivate,
  fileInfo,
  mkdirPrivate,
  readRegular,
  replaceName,
  requireSpace,
  syncDirectory,
  syncFile,
} from './install-files.js';

export type Installation = { kind: ReleaseAsset['kind']; root: NativePath; executable: NativePath };
export type Program = Omit<Installation, 'executable'> & {
  workspace: NativePath;
  stage: NativePath;
  old: NativePath;
  failed: NativePath;
  retained: NativePath;
  original: string;
  candidate?: string;
  backup?: string;
  token?: string;
};

const identifier = 'dev.session-to-bot.desktop';
const uninstallKey = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + identifier;
const retainedKey = 'Software\\' + identifier + '\\RetainedDirectory';
const exec = promisify(execFile);
const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';
const reservedSize = 64n * 1024n ** 2n;
const programName = 'SessionToBot';

export const samePath = (left: string, right: string) =>
  windows ? left.toLowerCase() === right.toLowerCase() : left === right;

export function identity(path: NativePath) {
  const info = fileInfo(path);
  if (!info) return;
  if (!info.isDirectory()) throw new Error('程序路径不是普通目录：' + path);
  return info.dev.toString() + ':' + info.ino.toString();
}

export function application({ kind, root }: Pick<Installation, 'root' | 'kind'>) {
  return kind === 'dmg'
    ? joinNative(root, 'Contents', 'Resources', 'app')
    : joinNative(root, 'app');
}

export function programExecutable({ kind, root }: Pick<Installation, 'root' | 'kind'>) {
  return kind === 'dmg'
    ? joinNative(root, 'Contents', 'MacOS', programName)
    : joinNative(root, programName + '.exe');
}

function ordinaryInside(root: NativePath, path: NativePath) {
  if (!fileInfo(path)?.isFile() || !isNativeSubPath(root, realpathSync(path)))
    throw new Error('程序文件不在安装目录内：' + path);
}

export function verifyApplication(
  kind: Installation['kind'],
  root: NativePath,
  expectedVersion?: string,
) {
  identity(root);
  const manifest = joinNative(application({ root, kind }), 'package.json');
  const executable = programExecutable({ root, kind });
  ordinaryInside(root, executable);
  ordinaryInside(root, manifest);
  ordinaryInside(
    root,
    joinNative(application({ root, kind }), 'dist', 'core', 'backend', 'main.js'),
  );
  const pkg = JSON.parse(readRegular(manifest).toString()) as { name?: string; version?: string };
  if (
    pkg.name !== 'session-to-bot' ||
    !pkg.version ||
    !/^\d+\.\d+\.\d+$/.test(pkg.version) ||
    (expectedVersion !== undefined && pkg.version !== expectedVersion)
  )
    throw new Error('程序包身份或版本不符：' + root);
}

async function command(
  file: string,
  args: string[],
  env?: Record<string, string>,
  timeout = 30_000,
) {
  const { stdout } = await exec(file, args, {
    windowsHide: true,
    timeout,
    maxBuffer: 1024 * 1024,
    ...(env && { env: { ...process.env, ...env } }),
  });
  return stdout.trim();
}

let macBoot: Promise<string> | undefined;

export async function processInstance(pid: number, executable: NativePath) {
  let started: string | undefined;
  let image: string | undefined;
  if (windows) {
    const row = await powershell(
      `
      # A missing PID is the normal outcome of waiting for the tray to exit.
      try {
        $p = [Diagnostics.Process]::GetProcessById([int]$env:STB_PROCESS)
      } catch [ArgumentException] {
        exit 0
      }
      if ($p.Path) {
        $p.StartTime.ToFileTimeUtc()
        $p.Path
      }
      `,
      { STB_PROCESS: String(pid) },
      5_000,
    );
    [started, image] = row.split(/\r?\n/);
  } else {
    const row = await command(
      '/bin/ps',
      ['-ww', '-p', String(pid), '-o', 'uid=,lstart=,comm='],
      {
        LC_ALL: 'C',
        TZ: 'UTC',
      },
      5_000,
    ).catch(error => {
      if (error.code === 1 && !error.stderr?.trim()) return '';
      throw error;
    });
    const match = /^(\d+)\s+(.+?\d{4})\s+(.+)$/.exec(row);
    if (match && Number(match[1]) === process.getuid?.()) [, , started, image] = match;
    if (mac && image && !isAbsoluteNative(image)) {
      const files = await command(
        '/usr/sbin/lsof',
        ['-anP', '-p', String(pid), '-d', 'txt', '-Fn'],
        undefined,
        5_000,
      ).catch(error => {
        if (error.code === 1 && !error.stderr?.trim()) return '';
        throw error;
      });
      image = /^n(\/.+)$/m.exec(files)?.[1];
    }
  }
  if (!started || !image || !isAbsoluteNative(image)) return;
  try {
    if (!samePath(realpathSync(nativePath(image)), executable)) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!mac) return started;
  const boot = await (macBoot ??= command('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid']));
  if (!boot) throw new Error('无法取得当前 macOS 启动标识');
  return boot + '/' + started;
}

export async function waitForProcessExit(
  pid: number,
  executable: NativePath,
  instance: string | undefined,
  description: string,
) {
  if (!instance) return;
  const deadline = Date.now() + 15_000;
  while ((await processInstance(pid, executable)) === instance) {
    if (Date.now() >= deadline) throw new Error(description + '未退出，请关闭程序后重试');
    await delay(150);
  }
}

function windowsSetupScript(script: string, env?: Record<string, string>) {
  return powershell(
    `$uninstall = 'HKCU:\\${uninstallKey}'
$retained = 'HKCU:\\${retainedKey}'
` + script,
    env,
  );
}

async function setupRegistry() {
  const json = await windowsSetupScript(`
    if (Test-Path -LiteralPath $uninstall) {
      $item = Get-ItemProperty -LiteralPath $uninstall
      @{root=$item.InstallLocation; version=$item.DisplayVersion; uninstall=$item.UninstallString} | ConvertTo-Json -Compress
    } else { '{}' }
  `);
  return JSON.parse(json) as { root?: string; version?: string; uninstall?: string };
}

async function verifySetup(root: NativePath, version?: string) {
  const setup = await setupRegistry();
  const uninstaller = joinNative(root, 'Uninstall.exe');
  if (
    !setup.root ||
    typeof setup.version !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(setup.version) ||
    !samePath(realpathSync(nativePath(setup.root)), root) ||
    typeof setup.uninstall !== 'string' ||
    !samePath(setup.uninstall, '"' + uninstaller + '"') ||
    !fileInfo(uninstaller)?.isFile() ||
    (version !== undefined && version !== setup.version)
  )
    throw new Error('Windows 安装目录和当前用户安装记录不匹配');
  return setup;
}

async function verifyMac(root: NativePath, version?: string) {
  const plist = joinNative(root, 'Contents', 'Info.plist');
  ordinaryInside(root, plist);
  const read = (name: string) =>
    command('/usr/bin/plutil', ['-extract', name, 'raw', '-o', '-', plist]);
  if (
    (await read('CFBundleIdentifier')) !== identifier ||
    (await read('CFBundleExecutable')) !== programName ||
    (version !== undefined && (await read('CFBundleShortVersionString')) !== version)
  )
    throw new Error('macOS 应用标识或版本不匹配');
  await command('/usr/bin/codesign', [
    '--verify',
    '--deep',
    '--strict',
    '-R=identifier "' + identifier + '"',
    root,
  ]);
}

export async function detectInstallation(): Promise<Installation | undefined> {
  if (!(mac && process.arch === 'arm64') && !(windows && process.arch === 'x64')) return;
  const launcher = nativePath(process.execPath);
  if (!samePath(nativeName(launcher), programName + (windows ? '.exe' : ''))) return;
  const executable = realpathSync(launcher);
  const root = mac
    ? nativeParent(nativeParent(nativeParent(executable)))
    : nativeParent(executable);
  if (mac) {
    if (
      !nativeName(root).endsWith('.app') ||
      !samePath(executable, programExecutable({ kind: 'dmg', root }))
    )
      return;
    verifyApplication('dmg', root);
    await verifyMac(root);
    return { kind: 'dmg', root, executable };
  }
  verifyApplication('zip', root);
  const setup = await setupRegistry();
  if (!Object.keys(setup).length) {
    if (fileInfo(joinNative(root, 'Uninstall.exe')))
      throw new Error('当前目录有卸载程序，但缺少安装注册信息');
    return { kind: 'zip', root, executable };
  }
  if (!setup.root) throw new Error('Windows 安装位置注册信息不完整');
  const registered = realpathSync(nativePath(setup.root));
  await verifySetup(registered);
  verifyApplication('setup', registered, setup.version);
  if (samePath(registered, root)) return { kind: 'setup', root, executable };
  if (fileInfo(joinNative(root, 'Uninstall.exe')))
    throw new Error('当前目录有卸载程序，但注册信息指向另一处安装');
  return { kind: 'zip', root, executable };
}

export async function restrictDirectory(path: NativePath) {
  checkPrivate(path);
  if (!windows) return;
  // Windows PowerShell can inherit an incompatible Security module from pwsh.
  // Use the framework ACL APIs without depending on module autoloading.
  await powershell(
    `
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [IO.Directory]::GetAccessControl($env:STB_PRIVATE)
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier])
    if ($owner.Value -ne $sid.Value -and $owner.Value -ne 'S-1-5-32-544') {
      throw '更新目录不属于当前用户'
    }
    if ($owner.Value -ne $sid.Value) { $acl.SetOwner($sid) }
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($entry in $acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier])) {
      $acl.RemoveAccessRuleSpecific($entry)
    }
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
    [IO.Directory]::SetAccessControl($env:STB_PRIVATE, $acl)
  `,
    { STB_PRIVATE: path },
  );
}

function treeSize(path: NativePath, flush = false, signedRoot?: NativePath): bigint {
  const info = fileInfo(path);
  if (info?.isFile()) {
    if (flush) syncFile(path);
    return info.size;
  }
  if (info?.isSymbolicLink() && signedRoot && isNativeSubPath(signedRoot, realpathSync(path)))
    return 0n;
  if (!info?.isDirectory()) throw new Error('安装目录包含不支持的链接或设备文件：' + path);
  let size = 0n;
  for (const entry of readDirSync(path))
    size += treeSize(joinNative(path, entry.name), flush, signedRoot);
  if (flush) syncDirectory(path);
  return size;
}

async function extractZip(zip: NativePath, output: NativePath) {
  await powershell(
    `
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($env:STB_PACKAGE)
    try {
      $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
      $free = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($env:STB_OUTPUT)).AvailableFreeSpace - 67108864
      foreach ($entry in $archive.Entries) {
        $isDirectory = $entry.FullName.EndsWith('/')
        $name = if ($isDirectory) { $entry.FullName.Substring(0, $entry.FullName.Length - 1) } else { $entry.FullName }
        $parts = $name.Split('/')
        $kind = ($entry.ExternalAttributes -shr 16) -band 61440
        if ($parts[0] -cne 'SessionToBot' -or ($parts.Length -eq 1 -and -not $isDirectory) -or
            -not $seen.Add($name) -or ($entry.ExternalAttributes -band 1024) -or
            ($kind -ne 0 -and $kind -ne $(if ($isDirectory) { 16384 } else { 32768 }))) {
          throw ('ZIP 条目类型或位置不安全：' + $entry.FullName)
        }
        foreach ($part in $parts) {
          if (-not $part -or $part -match '[<>:"\\\\|?*\\x00-\\x1f]|[. ]$|^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(\\.|$)') {
            throw ('ZIP 文件名不安全：' + $entry.FullName)
          }
        }
        $free -= $entry.Length
        if ($free -lt 0) { throw 'ZIP 解包空间不足' }
      }
      foreach ($entry in $archive.Entries) {
        $target = Join-Path $env:STB_OUTPUT $entry.FullName
        if ($entry.FullName.EndsWith('/')) { [void][IO.Directory]::CreateDirectory($target); continue }
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
        $source = $entry.Open()
        try {
          $file = [IO.File]::Open($target, 'CreateNew', 'Write', 'None')
          try {
            $source.CopyTo($file)
            if ($file.Length -ne $entry.Length) { throw 'ZIP 条目长度不符' }
            $file.Flush($true)
          } finally { $file.Dispose() }
        } finally { $source.Dispose() }
      }
    } finally { $archive.Dispose() }
  `,
    { STB_PACKAGE: zip, STB_OUTPUT: output },
    10 * 60_000,
  );
}

const mountPath = (program: Program) => joinNative(program.workspace, 'mount');

export async function detachImage(program: Program) {
  if (program.kind !== 'dmg') return;
  const mount = mountPath(program);
  if (
    fileInfo(mount)?.dev !== undefined &&
    fileInfo(mount)?.dev !== fileInfo(program.workspace)?.dev
  )
    await command('/usr/bin/hdiutil', ['detach', mount], undefined, 60_000);
}

export async function stageProgram(
  program: Program,
  packagePath: NativePath,
  targetVersion: string,
) {
  requireSpace(nativeParent(program.root), reservedSize);
  mkdirPrivate(program.workspace);
  await restrictDirectory(program.workspace);
  atomicFile(joinNative(program.workspace, 'owner'), program.token ?? '');
  syncDirectory(nativeParent(program.workspace));
  if (program.kind === 'setup') {
    // NSIS removes the old payload before writing its replacement.
    requireSpace(program.workspace, reservedSize + 3n * treeSize(program.root));
    return;
  }
  if (program.kind === 'dmg') {
    const mount = mountPath(program);
    mkdirPrivate(mount);
    try {
      await command(
        '/usr/bin/hdiutil',
        ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, packagePath],
        undefined,
        120_000,
      );
      const source = joinNative(mount, programName + '.app');
      verifyApplication('dmg', source, targetVersion);
      await verifyMac(source, targetVersion);
      requireSpace(program.workspace, treeSize(source, false, source) + reservedSize);
      await command('/usr/bin/ditto', [source, program.stage], undefined, 10 * 60_000);
      await verifyMac(program.stage, targetVersion);
      treeSize(program.stage, true, program.stage);
    } finally {
      await detachImage(program);
    }
  } else {
    const output = joinNative(program.workspace, 'unzip');
    mkdirPrivate(output);
    await extractZip(packagePath, output);
    replaceName(joinNative(output, programName), program.stage);
  }
  verifyApplication(program.kind, program.stage, targetVersion);
  program.candidate = identity(program.stage);
}

const metadata = (program: Program) => joinNative(program.workspace, 'metadata');
const setupMarker = (program: Program) =>
  joinNative(program.root, '.session-to-bot-update-' + nativeName(program.workspace));
const shortcutPaths = `
  $locations = @{
    desktop = [Environment]::GetFolderPath('DesktopDirectory')
    programs = [Environment]::GetFolderPath('Programs')
  }
`;

export async function backupProgram(program: Program, currentVersion: string) {
  if (identity(program.root) !== program.original) throw new Error('原安装目录已变化');
  verifyApplication(program.kind, program.root, currentVersion);
  if (program.kind !== 'setup') return;
  await verifySetup(program.root, currentVersion);
  treeSize(program.root);
  mkdirPrivate(metadata(program));
  await windowsSetupScript(
    shortcutPaths +
      `
    & reg.exe export 'HKCU\\${uninstallKey}' (Join-Path $env:STB_META 'uninstall.reg') /y | Out-Null
    if ($LASTEXITCODE -ne 0) { throw '无法备份卸载注册信息' }
    if (Test-Path -LiteralPath $retained) {
      & reg.exe export 'HKCU\\${retainedKey}' (Join-Path $env:STB_META 'retained.reg') /y | Out-Null
      if ($LASTEXITCODE -ne 0) { throw '无法备份保留目录注册信息' }
    }
    foreach ($id in $locations.Keys) {
      if (-not $locations[$id]) { throw '无法确定快捷方式目录' }
      $link = Join-Path $locations[$id] 'SessionToBot.lnk'
      if (Test-Path -LiteralPath $link) {
        $item = Get-Item -LiteralPath $link -Force
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '原快捷方式路径已被其他文件占用' }
        Copy-Item -LiteralPath $link -Destination (Join-Path $env:STB_META ($id + '.lnk'))
      }
    }
  `,
    { STB_META: metadata(program) },
  );
  copyTreeSync(program.root, program.old);
  treeSize(program.old, true);
  treeSize(metadata(program), true);
  verifyApplication(program.kind, program.old, currentVersion);
  program.backup = identity(program.old);
}

async function restoreSetup(program: Program) {
  await windowsSetupScript(
    shortcutPaths +
      `
    foreach ($item in @(@{key=$uninstall; file='uninstall.reg'}, @{key=$retained; file='retained.reg'})) {
      if (Test-Path -LiteralPath $item.key) { Remove-Item -LiteralPath $item.key -Recurse -Force }
      $source = Join-Path $env:STB_META $item.file
      if (Test-Path -LiteralPath $source) {
        & reg.exe import $source | Out-Null
        if ($LASTEXITCODE -ne 0) { throw '无法恢复安装注册信息' }
      }
    }
    foreach ($id in $locations.Keys) {
      $link = Join-Path $locations[$id] 'SessionToBot.lnk'
      $source = Join-Path $env:STB_META ($id + '.lnk')
      if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination $link -Force }
      elseif (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link -Force }
    }
  `,
    { STB_META: metadata(program) },
  );
  await flushSetupRegistry();
}

async function flushSetupRegistry() {
  await powershell(`
    foreach ($key in @('${uninstallKey}', '${retainedKey}', 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'Software')) {
      $item = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($key, $true)
      if ($item) { try { $item.Flush() } finally { $item.Dispose() } }
    }
  `);
}

export async function checkProgramIdle(program: Program, setup?: NativePath) {
  if (windows) {
    await powershell(
      `
      $busy = Get-CimInstance Win32_Process -Filter "Name = 'SessionToBot.exe' OR Name = 'tray.exe' OR Name = 'Uninstall.exe' OR Name LIKE '%-Setup.exe'" |
        Where-Object {
          ($_.ExecutablePath -and ($_.ExecutablePath -eq $env:STB_SETUP -or
            $_.ExecutablePath.StartsWith($env:STB_ROOT + '\\', [StringComparison]::OrdinalIgnoreCase))) -or
          ($_.Name -eq 'Uninstall.exe' -and $_.CommandLine -and $_.CommandLine.EndsWith('_?=' + $env:STB_ROOT, [StringComparison]::OrdinalIgnoreCase))
        }
      if ($busy) { throw '程序或安装器仍在运行' }
      foreach ($path in @('SessionToBot.exe','app\\node_modules\\@trayjs\\win32-x64\\bin\\tray.exe')) {
        $file = Join-Path $env:STB_ROOT $path
        if (Test-Path -LiteralPath $file) { [IO.File]::Open($file, 'Open', 'ReadWrite', 'None').Dispose() }
      }
    `,
      { STB_ROOT: program.root, STB_SETUP: setup ?? '' },
    );
    return;
  }
  const executables = [
    programExecutable(program),
    joinNative(application(program), 'node_modules', '@trayjs', 'darwin-arm64', 'bin', 'tray'),
  ].filter(file => fileInfo(file)?.isFile());
  if (!executables.length) return;
  const holders = await command('/usr/sbin/lsof', ['-nP', '-t', ...executables]).catch(error => {
    const result = error as { code?: unknown; stderr?: string };
    if (result.code === 1 && !result.stderr?.trim()) return '';
    throw error;
  });
  if (holders) throw new Error('程序仍被其他实例占用');
}

export async function switchProgram(program: Program, setup?: NativePath, version?: string) {
  if (identity(program.root) !== program.original) throw new Error('原安装目录已变化');
  if (program.kind === 'setup') {
    if (
      !setup ||
      !version ||
      !program.token ||
      !program.backup ||
      identity(program.old) !== program.backup
    )
      throw new Error('Windows 安装备份尚未就绪');
    const marker = setupMarker(program);
    if (fileInfo(marker)) throw new Error('安装标记与现有文件冲突');
    // A retained file keeps NSIS from deleting and recreating the directory during upgrade.
    atomicFile(marker, program.original, true);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(setup, ['/S', '/D=' + program.root], {
        argv0: '"' + setup + '"',
        env: { ...process.env, SESSION_TO_BOT_SETUP_TOKEN: program.token },
        windowsHide: true,
        windowsVerbatimArguments: true,
        stdio: 'ignore',
      });
      child.once('error', reject);
      child.once('exit', code =>
        code === 0 ? resolve() : reject(new Error('Windows 安装器退出：' + code)),
      );
    });
    if (
      identity(program.root) !== program.original ||
      readRegular(marker).toString() !== program.original
    )
      throw new Error('Windows 安装器更改了原目录身份');
    await verifySetup(program.root, version);
    await flushSetupRegistry();
    verifyApplication('setup', program.root, version);
    treeSize(program.root, true);
    return;
  }
  if (!program.candidate || identity(program.stage) !== program.candidate || fileInfo(program.old))
    throw new Error('待安装程序已变化');
  replaceName(program.root, program.old);
  replaceName(program.stage, program.root);
}

export function restoreProgramTree(program: Program) {
  const installed = identity(program.root);
  const saved = identity(program.old);
  if (program.kind === 'setup') {
    if (!program.backup) throw new Error('缺少可验证的 Windows 安装备份');
    if (installed !== program.backup) {
      if (
        saved !== program.backup ||
        (installed && installed !== program.original) ||
        (installed && fileInfo(program.failed))
      )
        throw new Error('Windows 原程序目录或备份身份不明');
      if (installed) replaceName(program.root, program.failed);
      replaceName(program.old, program.root);
    }
    return;
  }
  if (installed === program.original && !saved) return;
  if (
    saved !== program.original ||
    (installed && installed !== program.candidate) ||
    (installed && fileInfo(program.failed))
  )
    throw new Error('原程序目录或备份身份不明');
  if (installed) replaceName(program.root, program.failed);
  replaceName(program.old, program.root);
}

export async function restoreProgram(program: Program) {
  restoreProgramTree(program);
  if (program.kind === 'setup') await restoreSetup(program);
}

export function retainPortable(program: Program) {
  if (program.kind !== 'zip') return;
  if (identity(program.retained) === program.original && !fileInfo(program.old)) return;
  if (fileInfo(program.retained) || identity(program.old) !== program.original)
    throw new Error('无法保留旧便携版目录');
  replaceName(program.old, program.retained);
}

export function cleanSetupMarker(program: Program) {
  if (program.kind !== 'setup') return;
  const marker = setupMarker(program);
  if (!fileInfo(marker)) return;
  if (readRegular(marker).toString() !== program.original)
    throw new Error('Windows 安装标记已变化');
  rmSync(marker, { force: true });
}

export function checkSeparated(a: NativePath, b: NativePath) {
  if (samePath(a, b) || isNativeSubPath(a, b) || isNativeSubPath(b, a))
    throw new Error('安装、事务与机器人数据目录必须相互独立');
}

export function ownsWorkspace(program: Program) {
  if (!fileInfo(program.workspace)?.isDirectory()) return false;
  const marker = joinNative(program.workspace, 'owner');
  if (!fileInfo(marker)) return false;
  return readRegular(marker).toString() === program.token;
}

function xml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export async function registerLogin(label: string, args: string[], remove = false) {
  if (windows) {
    const value = args.map(arg => '"' + arg + '"').join(' ');
    await powershell(
      `
      $key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
      if (-not (Test-Path -LiteralPath $key)) { [void](New-Item -Path $key -Force) }
      # A missing value is normal on first install and repeated cleanup.
      $previous = (Get-Item -LiteralPath $key).GetValue($env:STB_LABEL, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      if ($null -ne $previous -and ($previous -isnot [string] -or $previous -cne $env:STB_RUN)) {
        if ($env:STB_REMOVE -eq 'yes') { return }
        throw '恢复入口已被其他进程占用'
      }
      if ($env:STB_REMOVE -eq 'yes') {
        if ($previous) { Remove-ItemProperty -LiteralPath $key -Name $env:STB_LABEL }
      } else {
        # The Run value has a documented length limit of 260 characters.
        if ($env:STB_RUN.Length -gt 260) { throw '恢复入口命令太长，请使用较短的数据目录' }
        [void](New-ItemProperty -LiteralPath $key -Name $env:STB_LABEL -Value $env:STB_RUN -PropertyType String -Force)
      }
      $run = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Run', $true)
      try { $run.Flush() } finally { $run.Dispose() }
    `,
      { STB_LABEL: label, STB_RUN: value, STB_REMOVE: remove ? 'yes' : 'no' },
    );
    return;
  }
  const directory = joinNative(realpathSync(nativePath(homedir())), 'Library', 'LaunchAgents');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!fileInfo(directory)?.isDirectory()) throw new Error('恢复登录项路径不安全');
  const path = joinNative(directory, label + '.plist');
  const plist =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0"><dict><key>Label</key><string>' +
    label +
    '</string>' +
    '<key>RunAtLoad</key><true/><key>ProgramArguments</key><array>' +
    args.map(arg => '<string>' + xml(arg) + '</string>').join('') +
    '</array></dict></plist>\n';
  const existing = fileInfo(path);
  if (existing && (!existing.isFile() || readRegular(path).toString() !== plist)) {
    if (remove) return;
    throw new Error('恢复入口已被其他进程占用');
  }
  if (remove) {
    rmSync(path, { force: true });
    syncDirectory(directory);
  } else if (!existing) {
    atomicFile(path, plist, true);
  }
}

export function probeWritable(directory: NativePath) {
  const probe = joinNative(directory, '.stb-write-' + randomBytes(8).toString('hex'));
  mkdirPrivate(probe);
  rmSync(probe, { force: true, recursive: true });
}
