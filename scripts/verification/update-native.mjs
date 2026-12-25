// Repack the compiled sources in a disposable directory. Only the source packages trust the test key.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { controlPaths, exchange } from '../../dist/core/backend/ipc/client.js';
import { openConfig } from '../../dist/core/backend/storage/config.js';
import { messages } from '../../dist/core/backend/storage/messages.js';
import {
  compareReleaseVersions,
  readReleaseKeys,
  releaseAssetName,
  RELEASE_INDEX_NAME,
  RELEASE_KINDS,
} from '../../src/tray/update/release-index.ts';
import { signReleaseIndex } from './release.mjs';

const win = process.platform === 'win32';
const platform = win ? 'windows' : 'macos';
assert(
  (win && process.arch === 'x64') || (process.platform === 'darwin' && process.arch === 'arm64'),
  'Use macOS arm64 or Windows x64',
);
const kinds = win ? ['setup', 'zip'] : ['dmg'];
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const { version } = manifest;
const previous = ['0.0.1', '0.0.2'];
assert(previous.every(source => compareReleaseVersions(version, source) > 0));
const candidate = resolve(process.argv[2] ?? 'release');
const receipt = JSON.parse(readFileSync(join(candidate, 'candidate.json'), 'utf8'));
assert.equal(receipt.platform, platform);
assert.equal(receipt.version, version);
assert.deepEqual(receipt.assets.map(asset => asset.kind).sort(), kinds.toSorted());
const temporary = realpathSync(process.env.RUNNER_TEMP || tmpdir());
const root = mkdtempSync(join(temporary, 'stb-'));
const target = join(root, 'target');
const source = join(root, 'source');
const sourceRelease = join(source, 'release');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const keyId = 'native-acceptance';
const publicKeys = JSON.stringify({ [keyId]: publicKey.export({ type: 'spki', format: 'pem' }) });
const stageCollision = join('dist', 'tray', 'assets', 'tray.png');
const key =
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\dev.session-to-bot.desktop';
const retained = 'HKCU:\\Software\\dev.session-to-bot.desktop\\RetainedDirectory';
const command = (file, args, options) =>
  execFileSync(file, args, { encoding: 'utf8', windowsHide: true, ...options }).trim();

function powershell(script, env) {
  const source = `$ErrorActionPreference = 'Stop'
    $key = '${key}'
    $retained = '${retained}'
    $links = 'Programs','DesktopDirectory' | ForEach-Object {
      Join-Path ([Environment]::GetFolderPath($_)) 'SessionToBot.lnk'
    }
    ${script}`;
  return command(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(source, 'utf16le').toString('base64'),
    ],
    { env: { ...process.env, ...env } },
  );
}

function assertNoSetup() {
  powershell(`
    foreach ($path in @($key, $retained) + $links) {
      if (Test-Path -LiteralPath $path) { throw "Existing Windows app state: $path" }
    }
  `);
}

function setupState(app, expected) {
  powershell(
    `
    $registration = Get-ItemProperty -LiteralPath $key
    if ($registration.InstallLocation -ne $env:STB_APP -or
        $registration.DisplayVersion -ne $env:STB_VERSION -or
        $registration.UninstallString -ne ('"{0}\\Uninstall.exe"' -f $env:STB_APP) -or
        (Test-Path -LiteralPath $retained)) {
      throw 'Unexpected Setup registration'
    }
    foreach ($link in $links) {
      $folder = (New-Object -ComObject Shell.Application).NameSpace((Split-Path $link))
      $target = $folder.ParseName((Split-Path $link -Leaf)).ExtendedProperty('System.Link.TargetParsingPath')
      if ($target -ne (Join-Path $env:STB_APP 'SessionToBot.exe')) {
        throw "Unexpected shortcut: $link"
      }
    }
  `,
    { STB_APP: app, STB_VERSION: expected },
  );
}

function invokeSetup(installer, app) {
  powershell(
    `
    # NSIS needs the unquoted /D switch last.
    $proc = Start-Process -FilePath $env:STB_INSTALLER -ArgumentList "/S /D=$env:STB_APP" -Wait -PassThru
    if ($proc.ExitCode) { throw "Fixture Setup failed: $($proc.ExitCode)" }
  `,
    { STB_INSTALLER: installer, STB_APP: app },
  );
}

function uninstall(app) {
  powershell(
    `
    if ((Test-Path -LiteralPath $key) -and
        (Get-ItemProperty -LiteralPath $key).InstallLocation -eq $env:STB_APP) {
      $proc = Start-Process -FilePath (Join-Path $env:STB_APP 'Uninstall.exe') -ArgumentList '/S' -Wait -PassThru
      if ($proc.ExitCode) { throw "Fixture uninstall failed: $($proc.ExitCode)" }
    }
    if ((Test-Path -LiteralPath $retained) -and
        (Get-ItemProperty -LiteralPath $retained).Path -eq $env:STB_APP) {
      throw 'Fixture uninstall left the retained-directory registration'
    }
  `,
    { STB_APP: app },
  );
  assertNoSetup();
}

function stopTray(app, keepPid = 0) {
  if (win) {
    powershell(
      `
      Get-CimInstance Win32_Process -Filter "Name = 'SessionToBot.exe' OR Name = 'tray.exe'" |
        Where-Object {
          $_.ProcessId -ne [int]$env:STB_KEEP_PID -and $_.ExecutablePath -and
          $_.ExecutablePath.StartsWith($env:STB_APP + '\\', [StringComparison]::OrdinalIgnoreCase)
        } | ForEach-Object { Stop-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
    `,
      { STB_APP: app, STB_KEEP_PID: String(keepPid) },
    );
    return;
  }
  for (const line of command('/bin/ps', ['-awwx', '-o', 'pid=,command=']).split('\n')) {
    const row = line.trim().match(/^(\d+)\s+(.*)$/);
    if (!row || Number(row[1]) === keepPid || !row[2].startsWith(app + '/')) continue;
    try {
      process.kill(Number(row[1]), 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
}

function installSource(kind, artifact, app, work) {
  if (kind === 'setup') {
    assertNoSetup();
    invokeSetup(artifact, app);
  } else if (kind === 'zip') {
    command('tar.exe', ['-xf', artifact, '-C', work]);
  } else {
    const mount = join(work, 'mount');
    command('/usr/bin/hdiutil', [
      'attach',
      '-readonly',
      '-nobrowse',
      '-mountpoint',
      mount,
      artifact,
    ]);
    try {
      command('/usr/bin/ditto', [join(mount, 'SessionToBot.app'), app]);
    } finally {
      command('/usr/bin/hdiutil', ['detach', mount]);
    }
  }
}

function repack(from) {
  writeFileSync(
    join(source, 'package.json'),
    JSON.stringify({
      ...manifest,
      version: from,
      scripts: { package: 'node scripts/package.ts' },
    }),
  );
  const args = win ? ['run', 'package', '--win-x64', '--setup'] : ['run', 'package', '--mac'];
  const options = {
    cwd: source,
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, STB_RELEASE_PUBLIC_KEYS: publicKeys, TEMP: temporary, TMP: temporary },
  };
  if (win) execFileSync('cmd.exe', ['/d', '/c', 'pnpm', ...args], options);
  else execFileSync('pnpm', args, options);
}

const robot = {
  id: 'native-update-fixture',
  name: 'Offline fixture',
  channelId: 'fixture',
  account: 'test',
  credentials: { token: 'offline' },
};
const binding = {
  id: 'original',
  robotId: robot.id,
  agent: 'fixture',
  sessionId: 'original-thread',
};
const row = {
  type: 'in',
  channelId: robot.channelId,
  robotId: robot.id,
  chatId: 'chat',
  bindingId: binding.id,
  time: 1,
  messageId: 'message',
  text: 'Preserve history',
};
async function fixtureData(profile) {
  const store = await openConfig(profile);
  try {
    await store.updateConfig(draft => {
      draft.robots.push(robot);
      draft.bindings.push(binding);
      draft.channelState[robot.id] = 'original-cursor';
    });
    await messages(profile).appendMessage(row);
  } finally {
    await store.close();
  }
}

async function until(check, message, timeout = 12 * 60_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(300);
  } while (Date.now() < deadline);
  throw new Error(message);
}

const load = path => JSON.parse(readFileSync(path, 'utf8'));
async function test(kind, from) {
  const work = join(root, kind + '-' + from);
  const app = join(
    work,
    { dmg: 'SessionToBot.app', zip: 'SessionToBot', setup: '安装 Test' }[kind],
  );
  const executable = win
    ? join(app, 'SessionToBot.exe')
    : join(app, 'Contents', 'MacOS', 'SessionToBot');
  const payload = win ? join(app, 'app') : join(app, 'Contents', 'Resources', 'app');
  const profile = join(work, 'profile');
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const cache = join(profile, 'updates', 'packages', releaseAssetName(version, kind));
  const paths = controlPaths(profile);
  const call = request => exchange(request, paths);
  const status = () => call({ command: 'status' });
  const env = {
    ...process.env,
    SESSION_TO_BOT_HOME: profile,
    SESSION_TO_BOT_WEIXIN: '',
    TEMP: temporary,
    TMP: temporary,
  };
  const run = (...args) => command(executable, args, { env, cwd: work, timeout: 90000 });
  const cli = (...args) => run(join(payload, 'dist', 'cli', 'main.js'), ...args);
  const handoff = (...args) =>
    run(resolve('scripts/verification/update-handoff.mjs'), root, target, ...args);
  const observe = async prior => {
    const dir = await until(
      () => readdirSync(work).find(name => /^\.session-to-bot-update-[a-f0-9]{20}$/.test(name)),
      'The installer did not create an isolated transaction',
      30_000,
    );
    const result = join(work, dir, 'result.json');
    try {
      const outcome = await until(() => {
        if (!existsSync(result)) return;
        const current = readFileSync(result, 'utf8');
        if (current === prior) return;
        const value = JSON.parse(current);
        assert(!value.message.startsWith('更新需要恢复'), value.message);
        if (
          existsSync(join(profile, 'upgrade.lock')) ||
          readdirSync(work).some(name => name.startsWith('.session-to-bot-update-lock-'))
        )
          return;
        return { result: value, recorded: current };
      }, 'Timed out waiting for the native update helper');
      const label = 'dev.session-to-bot.update.' + dir.slice(-20);
      await until(
        () => {
          // Reopening the tray can still fail after the initial result was written.
          const latest = load(result);
          assert(!latest.message.startsWith('更新需要恢复'), latest.message);
          return win
            ? powershell(
                `$run = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
                 if ($null -ne [Microsoft.Win32.Registry]::GetValue($run, $env:STB_LABEL, $null)) { 'active' }`,
                { STB_LABEL: label },
              ) === ''
            : !existsSync(join(homedir(), 'Library', 'LaunchAgents', label + '.plist'));
        },
        'The installer did not remove its login recovery entry',
        30_000,
      );
      return outcome;
    } catch (error) {
      const journal = join(work, dir, 'active', 'transaction.json');
      if (existsSync(journal)) console.error('Update phase:', load(journal).phase);
      if (existsSync(result)) console.error('Update result:', load(result));
      throw error;
    }
  };
  async function bridge(expected, running = false) {
    assert.equal(cli('--version'), expected);
    if (!running) {
      assert.equal(JSON.parse(cli('status', '--json')).running, false);
      cli('channel', 'robot', 'list', '--json');
    }
    const response = await status();
    assert(response.ok, JSON.stringify(response));
    assert.equal(response.data.version, expected);
    assert.equal(response.data.running, running);
    const saved = await call({ command: 'channel.binding.list' });
    assert.deepEqual(saved.data, [binding]);
    const history = await call({ command: 'channel.message.list', data: { robotId: robot.id } });
    assert.deepEqual(history.data.items, [row]);
    if (kind === 'setup') setupState(app, expected);
    return response.data.pid;
  }
  const digest = value => createHash('sha256').update(value).digest('hex');
  const keys = () =>
    [
      'control.key',
      '.session-to-bot.config.json',
      join('channels', robot.channelId, digest(robot.id), digest(row.chatId) + '.jsonl'),
    ].map(name => digest(readFileSync(join(profile, name))));

  async function interruptAfterSwitch() {
    const deadline = Date.now() + 90_000;
    const file = join(payload, 'package.json');
    while (Date.now() < deadline) {
      let installedVersion;
      try {
        installedVersion = load(file).version;
      } catch (error) {
        // The old app can move out of the way before the candidate takes its place.
        if (error.code !== 'ENOENT') throw error;
      }
      if (installedVersion === version) {
        const dir = readdirSync(work).find(name =>
          /^\.session-to-bot-update-[a-f0-9]{20}$/.test(name),
        );
        const active = join(work, dir, 'active');
        const journal = join(active, 'transaction.json');
        assert.equal(load(journal).phase, 'switching');
        const prefix = join(active, 'update') + ' ' + join(active, 'helper.mjs') + ' ';
        const worker = command('/bin/ps', ['-awwx', '-o', 'pid=,command='])
          .split('\n')
          .map(line => line.trim().match(/^(\d+)\s+(.*)$/))
          .find(match => match && match[2].startsWith(prefix) && match[2].endsWith(' --begin'));
        assert(worker, 'Expected the isolated installation helper');
        process.kill(Number(worker[1]), 'SIGKILL');
        assert.equal(load(journal).phase, 'switching');
        await delay(800);
        run();
        return;
      }
      const state = readdirSync(work).find(
        name => name.startsWith('.session-to-bot-update-') && !name.includes('lock-'),
      );
      if (state && existsSync(join(work, state, 'result.json')))
        throw Error(load(join(work, state, 'result.json')).message);
      await delay(15);
    }
    throw Error('Timed out waiting for application replacement');
  }
  const collision = join(payload, stageCollision);
  const marker = 'User-owned collision';
  let collisionCreated = false;
  let originalKeys;
  try {
    installSource(kind, join(sourceRelease, releaseAssetName(from, kind)), app, work);
    await fixtureData(profile);
    cli('start');
    await bridge(from, true);
    originalKeys = keys();
    const userNote = join(app, 'user-note.txt');
    const provokesRollback = kind !== 'zip' && from === previous[0];
    if (kind === 'zip')
      writeFileSync(userNote, 'Keep this outside the replacement', { flag: 'wx' });
    if (provokesRollback && win) {
      writeFileSync(collision, marker, { flag: 'wx' });
      collisionCreated = true;
    }
    const before = handoff();
    assert.match(before, /Installation handed off/);
    if (provokesRollback && !win) await interruptAfterSwitch();
    let { recorded, result } = await observe();
    if (provokesRollback) {
      assert.equal(result.ok, false, result.message);
      if (win) {
        assert.match(result.message, /Windows 安装器退出/);
        assert(result.backupPath, 'The failed installed tree should be quarantined');
        assert.equal(readFileSync(collision, 'utf8'), marker);
      } else {
        assert.match(result.message, /更新中断/);
        command('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
      }
      assert(existsSync(cache), 'Rollback must preserve the verified cache for retry');
      assert.deepEqual(keys(), originalKeys);
      stopTray(app, await bridge(from));
      if (win) {
        rmSync(collision);
        collisionCreated = false;
      }
      assert.match(handoff('cached-package'), /Installation handed off/);
      ({ result } = await observe(recorded));
      console.log(`${kind} ${from}: rollback and verified package reuse`);
    }
    assert.equal(result.ok, true, result.message);
    await bridge(version);
    cli('start');
    await bridge(version, true);
    cli('stop');
    assert.deepEqual(keys(), originalKeys);
    assert(!existsSync(cache), 'Successful installation should clear the package cache');
    assert.match(
      command(executable, [resolve('scripts/verification/release.mjs'), 'keys'], {
        env,
        cwd: payload,
      }),
      /Embedded release keys verified/,
    );
    if (kind === 'zip') {
      assert(!existsSync(userNote));
      assert.equal(
        readFileSync(join(result.backupPath, 'user-note.txt'), 'utf8'),
        'Keep this outside the replacement',
      );
      assert.equal(load(join(result.backupPath, 'app', 'package.json')).version, from);
    }
    console.log(
      `${kind}: ${from} -> ${version}, stopped bridge, config, key, binding and history verified`,
    );
  } finally {
    if ((await status()).ok) {
      await call({ command: 'daemon.shutdown' });
      await until(async () => !(await status()).ok, 'Fixture bridge did not shut down', 15_000);
    }
    stopTray(app);
    if (kind === 'setup') {
      // A failed handoff can leave our marker behind and trigger NSIS user-file retention.
      if (collisionCreated && existsSync(collision) && readFileSync(collision, 'utf8') === marker)
        rmSync(collision);
      uninstall(app);
    }
  }
  if (kind === 'setup') {
    assert(!existsSync(app), 'Clean uninstall left installation files');
    assert.deepEqual(keys(), originalKeys);
  }
}

try {
  console.log('Isolated native update fixture:', root);
  if (win) assertNoSetup();
  mkdirSync(target);
  for (const { kind, name, size, sha256 } of receipt.assets) {
    assert.equal(name, releaseAssetName(version, kind));
    const artifact = join(target, name);
    copyFileSync(join(candidate, name), artifact);
    assert.equal(statSync(artifact).size, size);
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(artifact)) hash.update(bytes);
    assert.equal(hash.digest('hex'), sha256);
  }
  const assets = RELEASE_KINDS.map(
    kind =>
      receipt.assets.find(asset => asset.kind === kind) ?? {
        // The signed schema requires all kinds. The other native job verifies its own real bytes.
        kind,
        name: releaseAssetName(version, kind),
        size: 1,
        sha256: '0'.repeat(64),
      },
  );
  const signed = signReleaseIndex(
    version,
    assets,
    { keyId, privateKey },
    readReleaseKeys(publicKeys),
  );
  writeFileSync(join(target, RELEASE_INDEX_NAME), signed);
  for (const directory of ['scripts', 'src/tray/update'])
    mkdirSync(join(source, directory), { recursive: true });
  for (const file of [
    'LICENSE',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'scripts/package.ts',
    'scripts/windows-setup.nsi',
    'src/tray/mac-reopen.m',
    'src/tray/update/release-index.ts',
  ])
    copyFileSync(file, join(source, file));
  cpSync('dist', join(source, 'dist'), { recursive: true });
  symlinkSync(resolve('node_modules'), join(source, 'node_modules'), win ? 'junction' : 'dir');
  if (win) {
    // A formerly unowned file collides only after the real upgraded Setup has run the old uninstaller.
    rmSync(join(source, stageCollision));
  }
  for (const from of previous) {
    repack(from);
    for (const kind of kinds) await test(kind, from);
    rmSync(sourceRelease, { recursive: true });
  }
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `\nSigned native handoff ${kinds.join(', ')} from ${previous.join(' and ')} to ${version} (${receipt.sha}) passed.\n`,
    );
  rmSync(root, { recursive: true, maxRetries: 5, retryDelay: 400 });
} catch (error) {
  console.error('Fixture retained for diagnosis:', root);
  throw error;
}
