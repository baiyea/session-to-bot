# Run with pwsh from the repository root. Never replace an existing registration.
param([string]$PreviousSetup)

$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$setup = (Resolve-Path "release/session-to-bot-$version-win32-x64-Setup.exe").Path
function Checksum($file) {
    if ((Get-FileHash -LiteralPath $file).Hash -ne ((Get-Content -LiteralPath "$file.sha256") -split ' ')[0]) {
        throw "Checksum mismatch: $file"
    }
}
Checksum $setup
$zip = $setup.Replace('-Setup.exe', '.zip')
Checksum $zip
if ($PreviousSetup) {
    $PreviousSetup = (Resolve-Path -LiteralPath $PreviousSetup).Path
    node "$PSScriptRoot/release.mjs" baseline "$PreviousSetup"
    if ($LASTEXITCODE) { throw 'Previous Setup verification failed' }
}
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\dev.session-to-bot.desktop'
$retained = 'HKCU:\Software\dev.session-to-bot.desktop\RetainedDirectory'
$links = 'Programs','DesktopDirectory' | ForEach-Object {
    Join-Path ([Environment]::GetFolderPath($_)) 'SessionToBot.lnk'
}
foreach ($entry in @($key, $retained) + $links) {
    if (Test-Path -LiteralPath $entry) { throw "Refusing to replace $entry" }
}
$root = [IO.Directory]::CreateTempSubdirectory('stb-test-').FullName
$app = Join-Path $root '安装 Test'
$env:SESSION_TO_BOT_HOME = Join-Path $root 'profile'
New-Item -ItemType Directory $env:SESSION_TO_BOT_HOME | Out-Null
$configFile = Join-Path $env:SESSION_TO_BOT_HOME '.session-to-bot.config.json'
function Install($installer = $setup) {
    # NSIS requires /D last and unquoted, even for paths containing spaces.
    (Start-Process $installer "/S /D=$app" -WindowStyle Hidden -Wait -PassThru).ExitCode
}
function Uninstall {
    $result = Start-Process "$app\Uninstall.exe" '/S' -WindowStyle Hidden -Wait -PassThru
    if ($result.ExitCode) { throw 'Uninstall failed' }
    foreach ($entry in @($key) + $links) {
        if (Test-Path -LiteralPath $entry) { throw "Uninstall left $entry" }
    }
}
function TestBridge([switch]$CheckLock, [switch]$CheckWeb) {
    $launcher = "$app\SessionToBot.exe"
    $shutdown = Join-Path $app 'shutdown-test.mjs'
    Set-Content $shutdown "import {requestControl} from './app/dist/core/backend/ipc/client.js'; if (!(await requestControl({command:'daemon.shutdown'})).ok) process.exitCode = 1"
    try {
        & "$app\stb.cmd" start
        if ($LASTEXITCODE) { throw 'Installed bridge failed to start' }
        $status = & "$app\stb.cmd" status --json | ConvertFrom-Json
        $daemon = Get-Process -Id $status.pid
        if ($daemon.Path -ne $launcher -or !$status.running) {
            throw 'Unexpected bridge instance'
        }
        if ($CheckLock -and (Install) -eq 0) { throw 'Overwrote a running installation' }
        if ($CheckWeb) {
            # Only the candidate must pass. Older baselines may lack the working Web IPC route.
            $web = & $launcher "$PSScriptRoot\windows-web.mjs" $status.pid $version | Out-String
            if ($LASTEXITCODE -or !$web.Contains('Installed Windows management IPC OK')) {
                throw 'Installed management page cannot reach the bridge'
            }
            Write-Host $web
        }
    } finally {
        $stop = Start-Process $launcher ('"{0}"' -f $shutdown) -WindowStyle Hidden -Wait -PassThru
        Remove-Item $shutdown
        if ($stop.ExitCode -or ($daemon -and !$daemon.WaitForExit(10000))) { throw 'Bridge shutdown failed' }
    }
}
try {
    $installDir = $app
    $installedProfile = $env:SESSION_TO_BOT_HOME
    try {
        Expand-Archive -LiteralPath $zip -DestinationPath "$root/portable"
        $app = Join-Path $root 'portable\SessionToBot'
        $env:SESSION_TO_BOT_HOME = Join-Path $root 'portable-profile'
        if ((& "$app\SessionToBot.exe" "$PSScriptRoot/release.mjs" keys | Out-String) -notmatch 'Embedded release keys verified' -or $LASTEXITCODE) {
            throw 'Portable ZIP release keys verification failed'
        }
        if ((& "$app\stb.cmd" --version) -ne $version -or $LASTEXITCODE) { throw 'Portable ZIP CLI failed' }
        TestBridge -CheckWeb
        Write-Host 'Portable ZIP CLI and management IPC OK'
    } finally {
        $app = $installDir
        $env:SESSION_TO_BOT_HOME = $installedProfile
        Remove-Item -LiteralPath "$root/portable", "$root/portable-profile" -Recurse -Force -ErrorAction SilentlyContinue
    }
    New-Item -ItemType Directory $app | Out-Null
    Set-Content "$app\other.txt" 'unrelated'
    if ((Install) -eq 0) { throw 'Accepted an unrelated nonempty directory' }
    Remove-Item "$app\other.txt"
    if ($PreviousSetup) {
        if ((Install $PreviousSetup) -ne 0) { throw 'Previous install failed' }
        Set-Content -LiteralPath $configFile -Value '{"robots":[],"bindings":[],"channelState":{}}'
        $oldConfig = (Get-FileHash $configFile).Hash
        $oldId = (Get-FileHash "$app\SessionToBot.exe").Hash
        $oldFiles = @(Get-ChildItem $app -File -Recurse -Force | ForEach-Object FullName)
        $sentinel = Join-Path "$app\app" 'user-note.txt'
        Set-Content -LiteralPath $sentinel 'keep inside old build'
        $sentinelHash = (Get-FileHash -LiteralPath $sentinel).Hash
    }
    foreach ($pass in 1..2) {
        if ((Install) -ne 0) { throw "Install $pass failed" }
        $registration = Get-ItemProperty $key
        if ($registration.InstallLocation -ne $app -or $registration.DisplayVersion -ne $version -or
            $registration.UninstallString -ne ('"{0}\Uninstall.exe"' -f $app)) { throw 'Invalid registration' }
        foreach ($link in $links) {
            $folder = (New-Object -ComObject Shell.Application).NameSpace((Split-Path $link))
            $target = $folder.ParseName((Split-Path $link -Leaf)).ExtendedProperty('System.Link.TargetParsingPath')
            if ($target -ne "$app\SessionToBot.exe") { throw "Wrong target in $link. Got '$target', expected '$app\SessionToBot.exe'" }
        }
        if ((& "$app\stb.cmd" --version) -ne $version -or $LASTEXITCODE) { throw 'Installed CLI failed' }
    }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $created = $false
    $lease = [Threading.EventWaitHandle]::new(
        $false, [Threading.EventResetMode]::ManualReset,
        "Global\dev.session-to-bot.desktop.Install.$sid", [ref]$created)
    $privateUninstaller = Join-Path $root 'Uninstall.exe'
    try {
        if (!$created) { throw 'An installation transaction is already active' }
        Copy-Item "$app\Uninstall.exe" $privateUninstaller
        if ((Install) -eq 0) { throw 'Manual Setup ignored the active install lease' }
        $env:SESSION_TO_BOT_SETUP_TOKEN = 'invalid-test-permit'
        if ((Install) -eq 0) { throw 'Setup accepted an unissued transaction permit' }
        $blocked = Start-Process $privateUninstaller "/S _?=$app" -WindowStyle Hidden -Wait -PassThru
        if (!$blocked.ExitCode -or !(Test-Path -LiteralPath "$app\SessionToBot.exe")) {
            throw 'Uninstall ignored the active install lease'
        }
        if ((Get-ItemProperty $key).DisplayVersion -ne $version) {
            throw 'Blocked installer changed the registered version'
        }
        node --input-type=module -e @'
import { withSetupLease } from './dist/tray/update/install-windows.js';
try {
  await withSetupLease('c'.repeat(64), async () => {
    throw new Error('Updater entered a held install lease');
  });
  throw new Error('Expected the updater to reject the active install lease');
} catch (error) {
  if (!error.message.includes('正在运行')) throw error;
}
'@
        if ($LASTEXITCODE) { throw 'Updater ignored the shared install lease' }
        $token = [Guid]::NewGuid().ToString('N')
        $permit = [Threading.EventWaitHandle]::new(
            $true, [Threading.EventResetMode]::AutoReset,
            "Global\dev.session-to-bot.desktop.Install.$sid.setup.$token", [ref]$created)
        try {
            if (!$created) { throw 'Could not create the Setup test permit' }
            $env:SESSION_TO_BOT_SETUP_TOKEN = $token
            if ((Install) -ne 0) { throw 'Setup rejected its transaction permit or child uninstaller' }
            if ((Install) -eq 0) { throw 'Setup reused its one-time transaction permit' }
        } finally {
            $permit.Dispose()
        }
    } finally {
        $env:SESSION_TO_BOT_SETUP_TOKEN = $null
        $lease.Dispose()
        Remove-Item -LiteralPath $privateUninstaller -Force -ErrorAction SilentlyContinue
    }
    if ((Install) -ne 0) { throw 'Reinstall failed after the live lease closed' }
    Write-Host 'Live Windows Setup/uninstall exclusion and release OK'
    Push-Location $root
    $options, $modulePath = $env:NODE_OPTIONS, $env:NODE_PATH
    try {
        $env:NODE_OPTIONS = $env:NODE_PATH = $null
        $output = & "$app\SessionToBot.exe" "$PSScriptRoot\feishu-sdk.mjs" | Out-String
        Write-Host $output
        if ($LASTEXITCODE -or !$output.Contains('Offline Feishu SDK OK')) { throw 'Installed Feishu SDK check failed' }
    } finally {
        $env:NODE_OPTIONS = $options
        $env:NODE_PATH = $modulePath
        Pop-Location
    }
    $archive = [IO.Compression.ZipFile]::OpenRead($setup.Replace('-Setup.exe', '.zip'))
    try {
        $count = 0
        $installed = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        [void]$installed.Add("$app\Uninstall.exe")
        foreach ($file in $archive.Entries) {
            if (!$file.Name -or !$file.FullName.StartsWith('SessionToBot/') -or $file.Name.StartsWith('._')) { continue }
            $path = Join-Path $app $file.FullName.Substring('SessionToBot/'.Length)
            [void]$installed.Add([IO.Path]::GetFullPath($path))
            $stream = $file.Open()
            try { $expected = (Get-FileHash -InputStream $stream).Hash }
            finally { $stream.Dispose() }
            if ((Get-FileHash -LiteralPath $path).Hash -ne $expected) { throw "Payload mismatch: $path" }
            $count++
        }
        if (!$count) { throw 'Empty ZIP' }
        Write-Host "$count installed files match the portable ZIP"
    } finally { $archive.Dispose() }
    if ($PreviousSetup) {
        if ((Get-FileHash $configFile).Hash -ne $oldConfig) { throw 'Upgrade modified previous config' }
        Write-Host 'Previous bridge config preserved across upgrade'
        $newId = (Get-FileHash "$app\SessionToBot.exe").Hash
        $obsolete = @($oldFiles | Where-Object { !$installed.Contains($_) })
        if ($oldId -eq $newId -and !$obsolete.Count) { throw 'Expected two different builds' }
        foreach ($file in $obsolete) {
            if (Test-Path -LiteralPath $file) { throw "Obsolete file survived upgrade: $file" }
        }
        if ((Get-FileHash -LiteralPath $sentinel).Hash -ne $sentinelHash) { throw 'Upgrade lost user file' }
        Write-Host "Build $oldId -> $newId, removed $($obsolete.Count) obsolete files"
    }
    Set-Content "$app\app\other.txt" 'keep'
    TestBridge -CheckLock -CheckWeb
    $before = (Get-FileHash $configFile).Hash
    Uninstall
    $userFiles = @("$app\app\other.txt")
    if ($PreviousSetup) { $userFiles += $sentinel }
    $remaining = @(Get-ChildItem $app -File -Recurse -Force | ForEach-Object FullName)
    if (Compare-Object $userFiles $remaining) { throw 'Unexpected files after uninstall' }
    # Even in the known previous directory, never overwrite a user file.
    Set-Content "$app\stb.cmd" 'user copy'
    if ((Install) -eq 0 -or (Get-Content "$app\stb.cmd") -ne 'user copy') {
        throw 'Reinstall overwrote a conflicting user file'
    }
    Remove-Item "$app\stb.cmd"
    if ((Install) -ne 0 -or (& "$app\stb.cmd" --version) -ne $version -or $LASTEXITCODE) {
        throw 'Reinstall in original directory failed'
    }
    if ((Get-FileHash $configFile).Hash -ne $before -or (Get-Content "$app\app\other.txt") -ne 'keep') {
        throw 'Uninstall/reinstall lost user data'
    }
    if ($PreviousSetup) {
        if ((Get-FileHash -LiteralPath $sentinel).Hash -ne $sentinelHash) { throw 'Reinstall lost user file' }
        Remove-Item -LiteralPath $sentinel
    }
    Remove-Item "$app\app\other.txt"
} finally {
    if ((Test-Path $key) -and (Get-ItemProperty $key).InstallLocation -eq $app) {
        Uninstall
    }
}
if ((Test-Path $app) -or (Test-Path $retained)) { throw 'Clean uninstall left installation state' }
if ((Get-FileHash $configFile).Hash -ne $before) { throw 'Uninstall modified the profile' }
Get-ChildItem $env:SESSION_TO_BOT_HOME -File -Force | Remove-Item
[IO.Directory]::Delete($env:SESSION_TO_BOT_HOME)
[IO.Directory]::Delete($root)
Write-Host 'Install, reinstall, locked file, shortcuts, CLI, uninstall and data retention OK'
