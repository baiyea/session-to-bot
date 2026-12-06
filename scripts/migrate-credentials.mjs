// Run once with the installed 0.1.1 executable. Never loaded by the new app.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { controlPaths } from '../dist/infrastructure/ipc/control-protocol.js'
import { openStore } from '../dist/infrastructure/sqlite/store.js'

const id = process.argv[2]
const path = join(controlPaths().directory, 'bridge.sqlite')
if (!id || !existsSync(path)) throw Error('需要指定已有机器人 ID 和现有数据目录')
const store = openStore(path)
try {
  const account = store.robotAccount(id)
  if (!account) throw Error()
  if (await store.credentials.get(id)) {
    console.log('已有 SQLite 凭据，跳过迁移')
  } else {
    const root = dirname(process.execPath)
    const app = process.platform === 'darwin' ? join(root, '../Resources/app') : join(root, 'app')
    const { credentialStore } = await import(pathToFileURL(join(app, 'dist/core/credentials.js')))
    const pair = await credentialStore().get(id)
    if (!pair?.appSecret || createHash('sha256').update(pair.appKey).digest('hex') !== account ||
        store.robotAccount(id) !== account || await store.credentials.get(id)) throw Error()
    await store.credentials.set(id, pair)
    const saved = await store.credentials.get(id)
    if (saved.appKey !== pair.appKey || saved.appSecret !== pair.appSecret) throw Error()
    console.log('已迁移并核对该机器人的 SQLite 凭据')
  }
} catch {
  console.error('未确认迁移成功。请检查旧版授权、机器人身份和数据目录。')
  process.exitCode = 1
} finally {
  store.close()
}
