import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const appName = 'Session to Bot'
const identifier = 'dev.session-to-bot.desktop'
const mac = process.platform === 'darwin'
const win = process.platform === 'win32'
if (!mac && !win) throw new Error('请在目标 macOS 或 Windows 系统构建安装包')
const repository = process.cwd()
const release = resolve('release')
const stage = mkdtempSync(join(tmpdir(), 'session-to-bot-package-'))
const bundle = join(stage, mac ? appName + '.app' : appName)
const entryFolder = mac ? join(bundle, 'Contents', 'MacOS') : bundle
const app = mac ? join(bundle, 'Contents', 'Resources', 'app') : join(bundle, 'app')
const runtimeName = win ? 'node.exe' : 'node'

function run(bin: string, args: string[], cwd = repository) {
  const result = spawnSync(bin, args, { stdio: 'inherit', cwd, windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(bin + ' 退出，状态 ' + result.status)
}

function guiSubsystem(file: string) {
  const binary = readFileSync(file)
  const pe = binary.readUInt32LE(0x3c)
  const header = pe + 24
  if (binary.toString('ascii', pe, pe + 4) !== 'PE\0\0'
    || ![0x10b, 0x20b].includes(binary.readUInt16LE(header))) throw new Error('Windows 启动器不是有效的 PE 文件')
  binary.writeUInt16LE(2, header + 68)
  writeFileSync(file, binary)
}

async function checksum(file: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

try {
  mkdirSync(release, { recursive: true })
  mkdirSync(entryFolder, { recursive: true })
  mkdirSync(join(app, 'runtime'), { recursive: true })
  mkdirSync(join(app, 'bin'), { recursive: true })
  const standalone = join(repository, 'src', 'web', '.next', 'standalone')
  if (!existsSync(join(standalone, 'src', 'web', 'server.js'))) throw new Error('缺少 Next.js standalone 构建')
  cpSync(standalone, join(app, 'web'), { recursive: true })
  cpSync(join(repository, 'dist'), join(app, 'dist'), { recursive: true })
  cpSync(join(repository, 'LICENSE'), join(app, 'LICENSE'))
  cpSync(process.execPath, join(app, 'runtime', runtimeName))
  const runtimeRoot = dirname(dirname(process.execPath))
  const nodeLicense = [
    join(dirname(process.execPath), 'LICENSE'),
    join(runtimeRoot, 'LICENSE'),
    join(runtimeRoot, 'node_modules', 'node-' + process.platform + '-' + process.arch, 'LICENSE'),
    join(runtimeRoot, 'node_modules', 'node-bin-' + process.platform + '-' + process.arch, 'LICENSE'),
  ].find(existsSync)
  if (!nodeLicense) throw new Error('缺少可随 Node.js 运行时分发的许可证')
  cpSync(nodeLicense, join(app, 'runtime', 'LICENSE'))

  const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  const dependencies = { ...manifest.dependencies }
  for (const name of ['next', 'react', 'react-dom']) delete dependencies[name]
  const executableManifest = { name: manifest.name, version: manifest.version, private: true, type: 'module', dependencies }
  lock.packages[''] = { name: manifest.name, version: manifest.version, dependencies }
  writeFileSync(join(app, 'package.json'), JSON.stringify(executableManifest))
  writeFileSync(join(app, 'package-lock.json'), JSON.stringify(lock))
  const npm = process.env.npm_execpath
  if (!npm) throw new Error('请通过 npm run package 构建安装包')
  run(process.execPath, [npm, 'ci', '--omit=dev', '--no-audit', '--no-fund'], app)
  rmSync(join(app, 'package-lock.json'))

  const blob = join(stage, 'launcher.blob')
  const config = join(stage, 'sea.json')
  writeFileSync(config, JSON.stringify({ main: resolve('dist/tray/launch.cjs'), output: blob, disableExperimentalSEAWarning: true }))
  run(process.execPath, ['--experimental-sea-config', config])
  const launcher = join(entryFolder, appName + (win ? '.exe' : ''))
  cpSync(process.execPath, launcher)
  if (mac) run('codesign', ['--remove-signature', launcher])
  const injection = [resolve('node_modules/postject/dist/cli.js'), launcher, 'NODE_SEA_BLOB', blob,
    '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2']
  if (mac) injection.push('--macho-segment-name', 'NODE_SEA')
  run(process.execPath, injection)
  if (win) guiSubsystem(launcher)
  rmSync(blob)
  rmSync(config)

  let artifact: string
  const stem = 'session-to-bot-' + manifest.version + '-' + process.platform + '-' + process.arch
  if (mac) {
    writeFileSync(join(app, 'bin', 'session-to-bot'), [
      '#!/bin/sh',
      'app_dir="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"',
      'exec "$app_dir/runtime/node" "$app_dir/dist/cli/main.js" "$@"',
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
    run('codesign', ['--sign', '-', '--force', '--deep', bundle])
    run('codesign', ['--verify', '--deep', '--strict', bundle])
    symlinkSync('/Applications', join(stage, 'Applications'))
    artifact = join(release, stem + '.dmg')
    run('hdiutil', ['create', '-ov', '-format', 'UDZO', '-fs', 'HFS+', '-volname', appName, '-srcfolder', stage, artifact])
  } else {
    writeFileSync(join(bundle, 'session-to-bot.cmd'),
      '@echo off\r\n"%~dp0app\\runtime\\node.exe" "%~dp0app\\dist\\cli\\main.js" %*\r\n')
    artifact = join(release, stem + '.zip')
    rmSync(artifact, { force: true })
    run('tar.exe', ['-a', '-c', '-f', artifact, '-C', stage, appName])
  }
  const digest = await checksum(artifact)
  writeFileSync(artifact + '.sha256', digest + '  ' + artifact.split(/[\\/]/).pop() + '\n')
  console.log(artifact)
  console.log('SHA-256 ' + digest)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
