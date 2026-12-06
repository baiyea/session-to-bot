import { readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { openStore } from '../../dist/infrastructure/sqlite/store.js'
import { startControlServer, controlPaths } from '../../dist/infrastructure/ipc/control.js'
import { createAdminWeb } from '../../dist/infrastructure/web/web-server.js'
import {assemble as createRuntime} from '../../dist/bootstrap/registry.js'
import {createHash} from 'node:crypto'
import { createInterface } from 'node:readline'

const home = process.env.SESSION_TO_BOT_HOME
if (!home || readdirSync(home).length) throw new Error('Use an empty isolated test directory')
const web = createAdminWeb()
const dbFile = process.env.SESSION_TO_BOT_HOME + '/test.sqlite'
let store = openStore(dbFile)
const titles = [
  '版本发布检查',
  '桌面共享队列排查',
  '机器人绑定交互',
  'Windows 安装包验收',
  '月报模板校对',
  '工作区权限检查',
  '消息回执整理',
]
const sessions = titles.map((title, i) => ({
  title,
  agent: 'codex',
  sessionId: 'demo-session-00' + (i + 1),
  cwd: '/Projects/' + (i < 4 ? 'session-to-bot' : 'report-studio'),
  source: 'desktop',
  availability: 'available',
}))
sessions.push({
  ...sessions[2],
  title: '项目名称'.repeat(25),
  cwd: '/Projects/' + 'x'.repeat(120),
  sessionId: 'demo-long',
})
for (const [i, name] of ['发布助手', '研发值班', '报告助手', '测试机器人'].entries()) {
  const id = 'r' + i
  store.addRobot({name,id,channelId:'dingtalk'},createHash('sha256').update(id).digest('hex'))
  await store.credentials.set(id, { appKey: id, appSecret: 'example' })
  if (i < 3) store.bindSession(id, sessions[i === 2 ? 4 : i],'desktop-queue')
}
function exchange(n, origin, question, reply) {
  store.accept({
    chat: { robotId: 'r0', chatId: 'group' },
    messageId: String(n),
    senderId: 'user',
    senderName: '林夏',
    chatName: '研发群',
    text: question,
    replyTarget: { type: 'group', id: 'group' },
  })
  const job = store.pendingFor(JSON.stringify(['codex',sessions[0].sessionId]))
  store.saveResult(job.id,{status:'completed',text:reply});store.beginReply(job.id)
  store.recordSent(job.id, 0, reply, Date.now(), origin)
  store.finish(job.id, 'completed')
}
exchange(0, undefined, '以前的消息', '旧版记录')
store.close()
const legacy = new DatabaseSync(dbFile)
legacy.exec("UPDATE robot_messages SET speaker='钉钉扫码机器人 · 12345678' WHERE direction='out'")

legacy.close()
store = openStore(dbFile)
for (let i = 1; i <= 25; i++) exchange(i, 'agent', '检查任务 ' + i, '检查完成')
exchange(26, 'system', '运行中能继续吗？', '会话正在使用，请稍后重试。')
exchange(
  27,
  'agent',
  '这次发布还需要检查什么？',
  '核对 macOS 和 Windows 安装包的校验值，再分别检查托盘启动、会话绑定和消息回传。',
)
exchange(
  28,
  'agent',
  'macOS 上怎么验证消息回传？',
  '从菜单栏打开管理后台，确认「发布助手」绑定到「版本发布检查」。在钉钉研发群发送测试消息后，核对这里的回复与群里收到的内容。',
)
let ticketId = 0
const confirmations = new Map()
const runtime = createRuntime({
  store,
  credentials: store.credentials,
  claude: { listSessions: async()=>{
    await new Promise(resolve=>setTimeout(resolve,350))
    return [{...sessions[0],agent:'claude',title:'Claude 测试',source:'cli'}]
  } },
  agent: { listSessions: async () => sessions },
  openWeb: web.open,
  desktopQueue: { check: async () => 'ready' },
  channel: ({ robotId }) => ({ connected: robotId !== 'r1', async connect() {}, async disconnect() {} }),
  robotName: async key => ({ 'ding-session': '会话助手', 'ding-list': '列表助手' })[key],
  provisioner: {
    async begin() {
      const deviceCode = String(++ticketId)
      return {
        verificationUrl: 'https://example.org/' + deviceCode,
        deviceCode,
        expiresAt: Date.now() + 120000,
        intervalMs: 1000,
      }
    },
    waitForRobot({ deviceCode }, signal) {
      return new Promise((resolve, reject) => {
        confirmations.set(deviceCode, (appKey, appSecret = 'example') => resolve({ appKey, appSecret }))
        signal.addEventListener('abort', () => reject(new Error('cancel')))
      }).finally(() => confirmations.delete(deviceCode))
    },
  },
})
const server = await startControlServer(runtime.handle, controlPaths())
try {
  await runtime.handle({ command: 'start' })
  console.log(String(await web.open()))
  for await (const line of createInterface({ input: process.stdin })) {
    if (line.startsWith('confirm ')) {
      const [, key, ticket = String(ticketId), secret] = line.split(' ')
      confirmations.get(ticket)(key, secret)
    }
    if (line === 'new-target') sessions.push({ ...sessions[0], title: '目录变更验证', sessionId: 'qr-move', cwd: '/before' })
    if (line === 'move-target') sessions.find(s => s.sessionId === 'qr-move').cwd = '/after'
    if(line==='claude-history'){
      const key={agent:'claude',sessionId:sessions[0].sessionId}
      const robotId=store.getSessionBinding(key).robotId
      store.accept({chat:{robotId,chatId:'test'},messageId:'one',senderId:'test',senderName:'u',chatName:'test',text:'synthetic',replyTarget:{type:'direct',id:'test'}})
      const {id}=store.pendingFor(JSON.stringify([key.agent,key.sessionId]))
      store.saveResult(id,{status:'completed',text:'Claude synthetic answer'})
      store.beginReply(id)
      store.recordSent(id,0,'Claude synthetic answer',Date.now(),'agent')
      store.finish(id,'completed')
    }
    if (line === 'open') console.log(String(await web.open()))
  }
} finally {
  await web.close()
  await server.close()
  await runtime.stop()
  store.close()
}
