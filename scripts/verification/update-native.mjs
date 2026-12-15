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
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { requestControl } from '../../dist/infrastructure/ipc/control-client.js';
import { controlPaths } from '../../dist/infrastructure/ipc/control-protocol.js';
import { openStore } from '../../dist/infrastructure/sqlite/store.js';
import {
  compareReleaseVersions,
  readReleaseKeys,
  releaseAssetName,
  RELEASE_INDEX_NAME,
  RELEASE_KINDS,
} from '../../src/lib/release-index.ts';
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

const robot = { id: 'native-update-fixture', name: 'Offline fixture', channelId: 'weixin' };
const session = { agent: 'codex', sessionId: 'native-update-fixture', cwd: root };
const secret = { userId: 'fixture-user', token: 'fixture-only' };
function fixtureData(profile, binding) {
  const file = join(profile, 'bridge.sqlite');
  const store = openStore(file);
  try {
    if (!binding) {
      // Disabled Weixin keeps the synthetic job pending without any external delivery attempt.
      store.addRobot(robot, 'fixture-account', secret);
      binding = store.bindSession(robot.id, session, 'desktop-queue');
      store.accept({
        chat: { robotId: robot.id, chatId: secret.userId },
        messageId: 'message',
        senderId: secret.userId,
        senderName: 'Fixture',
        chatName: 'Fixture chat',
        text: 'Preserve this pending message',
        replyTarget: {
          type: 'direct',
          id: secret.userId,
          receivedAt: Date.now(),
          contextToken: 'fixture-reply',
        },
      });
    }
    assert.deepEqual(
      store.listRobots().map(item => ({ ...item })),
      [robot],
    );
    store.verify();
    assert.deepEqual(store.credentials.read(robot.id), secret);
    assert.deepEqual(store.getRobotBinding(robot.id), binding);
    assert.deepEqual(
      store.listRobotMessages(binding.id).items.map(item => [item.direction, item.text]),
      [['in', 'Preserve this pending message']],
    );
  } finally {
    store.close();
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(
      db
        .prepare('SELECT status FROM deliveries')
        .all()
        .map(row => row.status),
      ['pending'],
    );
  } finally {
    db.close();
  }
  return binding;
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
  const call = request => requestControl(request, paths);
  const status = () => call({ command: 'status' });
  const env = {
    ...process.env,
    SESSION_TO_BOT_HOME: profile,
    SESSION_TO_BOT_WEIXIN: '',
    TEMP: temporary,
    TMP: temporary,
  };
  const run = (...args) => command(executable, args, { env, cwd: work });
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
        () =>
          win
            ? powershell(
                `if (Get-ItemPropertyValue -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name $env:STB_LABEL -ErrorAction SilentlyContinue) { 'active' }`,
                { STB_LABEL: label },
              ) === ''
            : !existsSync(join(homedir(), 'Library', 'LaunchAgents', label + '.plist')),
        'The installer did not remove its login recovery entry',
        30_000,
      );
      return outcome;
    } catch (error) {
      const journal = join(work, dir, 'active', 'transaction.json');
      if (existsSync(journal)) console.error('Update journal:', load(journal));
      if (existsSync(result)) console.error('Update result:', load(result));
      throw error;
    }
  };
  async function bridge(expected) {
    const response = await status();
    assert(response.ok, JSON.stringify(response));
    const state = response.data;
    assert.equal(state.version, expected);
    assert.equal(state.state, 'running');
    assert.equal(state.maintenance, false);
    assert.equal(realpathSync(state.executable), realpathSync(executable));
    assert.deepEqual(state.robots, [{ ...robot, status: 'stopped' }]);
    assert.equal(cli('--version'), expected);
    if (kind === 'setup') setupState(app, expected);
    return state.pid;
  }
  const keys = () =>
    ['credentials.key', 'control.key'].map(name => readFileSync(join(profile, name)));
  let binding;
  let originalKeys;
  try {
    installSource(kind, join(sourceRelease, releaseAssetName(from, kind)), app, work);
    binding = fixtureData(profile);
    cli('start');
    await bridge(from);
    originalKeys = keys();
    const userNote = join(app, 'user-note.txt');
    const collision = join(payload, stageCollision);
    const provokesRollback = kind === 'setup' && from === previous[0];
    if (kind === 'zip')
      writeFileSync(userNote, 'Keep this outside the replacement', { flag: 'wx' });
    if (provokesRollback) writeFileSync(collision, 'User-owned collision', { flag: 'wx' });
    const before = handoff();
    assert.match(before, /Installation handed off/);
    let { recorded, result } = await observe();
    if (provokesRollback) {
      assert.equal(result.ok, false, result.message);
      assert.match(result.message, /Windows 安装器退出/);
      assert(result.backupPath, 'The failed installed tree should be quarantined');
      assert.equal(readFileSync(collision, 'utf8'), 'User-owned collision');
      assert(existsSync(cache), 'Rollback must preserve the verified cache for retry');
      fixtureData(profile, binding);
      assert.deepEqual(keys(), originalKeys);
      stopTray(app, await bridge(from));
      rmSync(collision);
      assert.match(handoff('cached-package'), /Installation handed off/);
      ({ result } = await observe(recorded));
      console.log(
        `Windows Setup ${from}: checked rollback, old bridge, registry and verified cache reuse`,
      );
    }
    assert.equal(result.ok, true, result.message);
    await bridge(version);
    fixtureData(profile, binding);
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
      `${kind}: ${from} -> ${version}, running bridge, credentials, binding and pending delivery verified`,
    );
  } finally {
    const state = await status();
    if (
      state.ok &&
      state.data.executable &&
      existsSync(executable) &&
      realpathSync(state.data.executable) === realpathSync(executable)
    ) {
      await call({ command: 'shutdown' });
      await until(async () => !(await status()).ok, 'Fixture bridge did not shut down', 15_000);
    }
    stopTray(app);
    if (kind === 'setup') uninstall(app);
  }
  if (kind === 'setup') {
    assert(!existsSync(app), 'Clean uninstall left installation files');
    fixtureData(profile, binding);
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
  for (const directory of ['scripts', 'src/lib', 'src/web/.next'])
    mkdirSync(join(source, directory), { recursive: true });
  for (const file of [
    'LICENSE',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'scripts/package.ts',
    'scripts/windows-setup.nsi',
    'src/lib/release-index.ts',
  ])
    copyFileSync(file, join(source, file));
  for (const directory of ['dist', 'src/web/.next/standalone'])
    cpSync(directory, join(source, directory), { recursive: true });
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
