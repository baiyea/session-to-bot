import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { readReleaseKeys, RELEASE_KEYS_ASSET } from '../src/tray/update/release-index.ts'

const identifier = 'dev.session-to-bot.desktop'
const crossWin = process.argv.includes('--win-x64') && process.platform === 'darwin'
const targetPlatform = crossWin ? 'win32' : process.platform
const targetArch = crossWin ? 'x64' : process.arch
const mac = targetPlatform === 'darwin'
const win = targetPlatform === 'win32'
if (!mac && !win) throw new Error('请使用 macOS 或 Windows 构建安装包')
if (process.argv.includes('--mac') && !mac) throw new Error('dist:mac 需要 macOS')
if (process.argv.includes('--win-x64') && targetArch !== 'x64') throw new Error('dist:win 需要 macOS 或 Windows x64')
const appName = 'SessionToBot'
const repository = process.cwd()
const developerId = process.argv.includes('--developer-id')
const identity = process.env.STB_MAC_SIGNING_IDENTITY
if (developerId && (!mac || !identity || !/^[A-F0-9]{40}$/i.test(identity) || !process.env.STB_MAC_STAGE))
  throw new Error('请通过 pnpm run dist:mac:notarized 构建公证包')
const release = developerId ? resolve(process.env.STB_MAC_STAGE!) : resolve('release')
const stage = mkdtempSync(join(tmpdir(), 'session-to-bot-package-'))
const bundle = join(stage, mac ? appName + '.app' : appName)
const entryFolder = mac ? join(bundle, 'Contents', 'MacOS') : bundle
const app = mac ? join(bundle, 'Contents', 'Resources', 'app') : join(bundle, 'app')

function run(bin: string, args: string[], cwd = repository) {
  const result = spawnSync(bin, args, { stdio: 'inherit', cwd, windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(bin + ' 退出，状态 ' + result.status)
}

function guiSubsystem(file: string) {
  const binary = readFileSync(file)
  const pe = binary.readUInt32LE(0x3c)
  const header = pe + 24
  const format = binary.readUInt16LE(header)
  if (binary.toString('ascii', pe, pe + 4) !== 'PE\0\0'
    || ![0x10b, 0x20b].includes(format)) throw new Error('Windows 启动器不是有效的 PE 文件')
  binary.writeUInt16LE(2, header + 68)
  binary.writeUInt32LE(0, header + 64)
  // Injection invalidates the original Node.js signature.
  const certificate = header + (format === 0x20b ? 112 : 96) + 4 * 8
  binary.fill(0, certificate, certificate + 8)
  writeFileSync(file, binary)
}

async function checksum(file: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

// Both the pre-install collision check and uninstaller use the exact same payload.
function payloadList(directory: string, prefix = '$INSTDIR'): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (/[\r\n"\\*?$]/.test(entry.name)) throw new Error('不支持的安装文件名 ' + entry.name)
    const path = prefix + '\\' + entry.name
    return entry.isDirectory()
      ? [...payloadList(join(directory, entry.name), path), '!insertmacro PayloadDir "' + path + '"']
      : ['!insertmacro PayloadFile "' + path + '"']
  })
}

function windowsSetup(version: string, stem: string) {
  const compiler = process.env.MAKENSIS || (process.platform === 'win32' && [
    join(process.env.LOCALAPPDATA || '', 'Programs', 'NSIS', 'makensis.exe'),
    join(process.env['ProgramFiles(x86)'] || '', 'NSIS', 'makensis.exe'),
  ].find(existsSync)) || 'makensis'
  const filename = stem + '-Setup.exe'
  const setup = join(release, filename)
  cpSync(join(repository, 'scripts', 'windows-setup.nsi'), join(stage, 'setup.nsi'))
  writeFileSync(join(stage, 'payload.nsh'), payloadList(bundle).join('\n'))
  const flag = process.platform === 'win32' ? '/' : '-'
  run(compiler, [flag + 'V2', flag + 'INPUTCHARSET', 'UTF8', flag + 'DVERSION=' + version,
    flag + 'DAPPID=' + identifier, flag + 'DOUTPUT=' + filename, 'setup.nsi'], stage)
  cpSync(join(stage, filename), setup)
  return setup
}

async function nodeDistribution() {
  if (crossWin) {
    const version = process.versions.node
    const filename = 'node-v' + version + '-win-x64.zip'
    const base = 'https://nodejs.org/dist/v' + version + '/'
    const [archive, manifest] = await Promise.all([
      fetch(base + filename, { signal: AbortSignal.timeout(120_000) }),
      fetch(base + 'SHASUMS256.txt', { signal: AbortSignal.timeout(15_000) }),
    ])
    if (!archive.ok || !manifest.ok) throw new Error('无法下载官方 Windows Node.js 运行时')
    const expected = (await manifest.text()).split(/\r?\n/).map(line => line.trim().split(/\s+/))
      .find(([, entry]) => entry === filename)?.[0]
    const path = join(stage, filename)
    writeFileSync(path, Buffer.from(await archive.arrayBuffer()))
    if (!expected || await checksum(path) !== expected) throw new Error('Windows Node.js 运行时校验失败')
    run('/usr/bin/ditto', ['-x', '-k', path, stage])
    const directory = join(stage, 'node-v' + version + '-win-x64')
    return { executable: join(directory, 'node.exe'), license: join(directory, 'LICENSE') }
  }
  const root = dirname(dirname(process.execPath))
  const arch = process.platform + '-' + process.arch
  const license = [
    join(dirname(process.execPath), 'LICENSE'), join(root, 'LICENSE'),
    join(root, 'node_modules', 'node-' + arch, 'LICENSE'),
    join(root, 'node_modules', 'node-bin-' + arch, 'LICENSE'),
  ].find(existsSync)
  if (!license) throw new Error('缺少可随 Node.js 运行时分发的许可证')
  return { executable: process.execPath, license }
}

try {
  mkdirSync(release, { recursive: true })
  mkdirSync(entryFolder, { recursive: true })
  mkdirSync(join(app, 'bin'), { recursive: true })
  cpSync(join(repository, 'dist'), join(app, 'dist'), { recursive: true })
  cpSync(join(repository, 'LICENSE'), join(app, 'LICENSE'))
  const runtime = await nodeDistribution()
  cpSync(runtime.license, join(app, 'LICENSE-Node'))

  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  const pnpm = process.env.npm_execpath
  if (!pnpm || !process.env.npm_config_user_agent?.startsWith('pnpm/')) throw new Error('请通过 pnpm run dist:mac 或 dist:win 打包')
  for (const name of ['package.json', 'pnpm-lock.yaml']) cpSync(name, join(app, name))
  // Sign private copies, never hard links to the pnpm store.
  writeFileSync(join(app, 'pnpm-workspace.yaml'), JSON.stringify({
    packages: ['.'], nodeLinker: 'hoisted', packageImportMethod: 'copy',
    supportedArchitectures: { os: [targetPlatform], cpu: [targetArch] },
  }))
  const args = ['install', '--prod', '--frozen-lockfile', '--ignore-scripts']
  if (/\.[cm]?js$/.test(pnpm)) run(process.execPath, [pnpm, ...args], app)
  else run(pnpm, args, app)
  // pnpm's unused CLI shims are symlinks on macOS. ditto archives the link,
  // while NSIS embeds its target. Keep the runtime modules in both formats.
  if (win) rmSync(join(app, 'node_modules', '.bin'), { recursive: true, force: true })
  for (const name of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'node_modules/.modules.yaml',
    'node_modules/.pnpm', 'node_modules/.pnpm-workspace-state-v1.json']) {
    rmSync(join(app, name), { recursive: true, force: true })
  }
  const { name, version, dependencies } = manifest
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name, version, private: true, type: 'module', dependencies }))

  const blob = join(stage, 'launcher.blob')
  const config = join(stage, 'sea.json')
  const keyFile = join(stage, RELEASE_KEYS_ASSET)
  const releaseKeys = readReleaseKeys(process.env.STB_RELEASE_PUBLIC_KEYS || '{}')
  if (process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_REF_TYPE === 'tag' && releaseKeys.size === 0) {
    throw new Error('稳定标签打包需要配置发布公钥')
  }
  writeFileSync(keyFile, JSON.stringify(Object.fromEntries(
    Array.from(releaseKeys, ([id, key]) => [id, key.export({ type: 'spki', format: 'pem' })]),
  )))
  writeFileSync(config, JSON.stringify({ main: resolve('dist/tray/launch.cjs'), output: blob, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false, assets: { [RELEASE_KEYS_ASSET]: keyFile } }))
  run(process.execPath, ['--experimental-sea-config', config])
  const launcher = join(entryFolder, appName + (win ? '.exe' : ''))
  cpSync(runtime.executable, launcher)
  if (mac) run('codesign', ['--remove-signature', launcher])
  if (win) guiSubsystem(launcher)
  const injection = [resolve('node_modules/postject/dist/cli.js'), launcher, 'NODE_SEA_BLOB', blob,
    '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2']
  if (mac) injection.push('--macho-segment-name', 'NODE_SEA')
  run(process.execPath, injection)
  rmSync(blob)
  rmSync(config)
  rmSync(keyFile)

  let artifact: string
  const stem = 'session-to-bot-' + manifest.version + '-' + targetPlatform + '-' + targetArch
  if (mac) {
    const reopen = join(app, 'dist', 'tray', 'mac-reopen.node')
    const headers = resolve(dirname(runtime.executable), '..', 'include', 'node')
    run('/usr/bin/clang', ['-arch', targetArch === 'x64' ? 'x86_64' : targetArch,
      '-mmacosx-version-min=13.5', '-bundle', '-fobjc-arc', '-framework', 'AppKit', '-undefined', 'dynamic_lookup',
      '-I', headers, 'src/tray/mac-reopen.m', '-o', reopen])
    if (!developerId) run('codesign', ['--sign', '-', '--force', reopen])
    writeFileSync(join(app, 'bin', 'stb'), [
      '#!/bin/sh',
      'app_dir="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"',
      'exec "$app_dir/../../MacOS/SessionToBot" "$app_dir/dist/cli/main.js" "$@"',
      '',
    ].join('\n'), { mode: 0o755 })
    writeFileSync(join(bundle, 'Contents', 'Info.plist'), [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '<key>CFBundleName</key><string>' + appName + '</string>',
      '<key>CFBundleDisplayName</key><string>' + appName + '</string>',
      '<key>CFBundleExecutable</key><string>' + appName + '</string>',
      '<key>CFBundleIdentifier</key><string>' + identifier + '</string>',
      '<key>CFBundleShortVersionString</key><string>' + manifest.version + '</string>',
      '<key>CFBundleVersion</key><string>' + manifest.version + '</string>',
      '<key>CFBundlePackageType</key><string>APPL</string>',
      '<key>LSUIElement</key><true/>',
      '</dict></plist>',
    ].join('\n'))
    const verifyIdentity = (file: string) => run('/usr/bin/codesign', [
      '--verify', '--strict', '-R=anchor apple generic and certificate leaf = H"' + identity + '"', file,
    ])
    if (developerId) {
      const flags = ['--force', '--timestamp', '--options', 'runtime', '--sign', identity!]
      const tray = join(app, 'node_modules', '@trayjs', 'darwin-' + targetArch, 'bin', 'tray')
      for (const file of [tray, reopen]) run('/usr/bin/codesign', [...flags, file])
      run('/usr/bin/codesign', [...flags, '--entitlements', 'scripts/mac-entitlements.plist', bundle])
      // Hardened runtime validates the native module against the launcher's team.
      for (const file of [tray, reopen, bundle]) verifyIdentity(file)
    } else run('codesign', ['--sign', '-', '--force', '--deep', bundle])
    run('codesign', ['--verify', '--deep', '--strict', bundle])
    symlinkSync('/Applications', join(stage, 'Applications'))
    artifact = join(release, stem + '.dmg')
    run('hdiutil', ['create', '-ov', '-format', 'UDZO', '-fs', 'HFS+', '-volname', appName, '-srcfolder', stage, artifact])
    if (developerId) {
      run('/usr/bin/codesign', ['--timestamp', '--sign', identity!, artifact])
      verifyIdentity(artifact)
    }
  } else {
    writeFileSync(join(bundle, 'stb.cmd'),
      '@echo off\r\n"%~dp0SessionToBot.exe" "%~dp0app\\dist\\cli\\main.js" %*\r\n')
    artifact = join(release, stem + '.zip')
    rmSync(artifact, { force: true })
    if (crossWin) run('/usr/bin/ditto', ['-c', '-k', '--keepParent', bundle, artifact])
    else run('tar.exe', ['-a', '-c', '-f', artifact, '-C', stage, appName])
  }
  async function record(file: string) {
    const digest = await checksum(file)
    writeFileSync(file + '.sha256', digest + '  ' + file.split(/[\\/]/).pop() + '\n')
    console.log(file)
    console.log('SHA-256 ' + digest)
  }
  // Stapling changes the disk image. Only publish the digest of its final bytes.
  if (!developerId) await record(artifact)
  if (win && process.argv.includes('--setup')) await record(windowsSetup(version, stem))
} finally {
  rmSync(stage, { recursive: true, force: true })
}
