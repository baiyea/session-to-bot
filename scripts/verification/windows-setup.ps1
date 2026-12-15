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
Checksum ($setup.Replace('-Setup.exe', '.zip'))
if ($PreviousSetup) {
    $PreviousSetup = (Resolve-Path -LiteralPath $PreviousSetup).Path
    Checksum $PreviousSetup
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
function TestBridge([switch]$CheckLock) {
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
        if ($CheckLock) {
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
    TestBridge -CheckLock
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
