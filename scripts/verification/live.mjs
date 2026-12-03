import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { globSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'

const original = '01a20b77-a0a2-78e1-bda3-bd237de4a48d'
const botName = 'sessiontobot'

function one(rows, label) {
  assert(rows.length === 1, label + ': expected exactly one match')
  return rows[0]
}

export function peer(chat, messages, userName) {
  assert(chat.type === 'direct' && chat.chatId && userName && messages.every(m =>
    m.conversationId === chat.chatId && m.senderId && [botName, userName].includes(m.sender)), 'Unexpected chat identity')
  const id = name => one([...new Set(messages.filter(m => m.sender === name).map(m => m.senderId))], 'sender')
  const bot = id(botName)
  const user = id(userName)
  assert(bot !== user)
  return { bot, user, cid: chat.chatId }
}

export function replyEvidence(rows, target, prompt, marker) {
  const match = (id, text) => {
    const hits = rows.filter(m => m.conversationId === target.cid && m.senderId === id && m.messageId && m.text === text)
    assert(hits.length <= 1, 'Duplicate DingTalk message')
    return hits[0]
  }
  const incoming = match(target.user, prompt)
  const outgoing = match(target.bot, marker)
  if (incoming && outgoing && incoming.messageId !== outgoing.messageId) return { incoming, outgoing }
}

export function turnEvidence(events, threadId, prompt, marker) {
  const requests = events.filter(p => p.type === 'item_completed' && p.thread_id === threadId &&
    p.item?.type === 'UserMessage' && p.item.content.some(part => part.text === prompt))
  assert(requests.length <= 1, 'Duplicate Codex turn')
  const turn = requests[0]?.turn_id
  if (!turn) return
  const completed = events.filter(p => p.type === 'task_complete' && p.turn_id === turn)
  assert(completed.length <= 1, 'Duplicate completion')
  if (completed[0]?.last_agent_message === marker) return turn
}

export function sameBinding(a, b) {
  return !!b && a.id === b.id && a.robotId === b.robotId && a.session.agent === b.session.agent &&
    a.session.sessionId === b.session.sessionId && a.session.cwd === b.session.cwd &&
    a.projectSessionId === b.projectSessionId && a.executionMode === b.executionMode &&
    a.executionRevision === b.executionRevision
}

export async function withDirect(initial, read, change, probe) {
  const direct = { ...initial, executionMode: 'direct', executionRevision: initial.executionRevision + 1 }
  assert(initial.executionMode === 'project' && sameBinding(initial, await read()), 'Binding changed before test')
  let rejected = false
  try {
    await change(initial, 'direct').catch(error => {
      rejected = error.code === 'binding_changed'
      throw error
    })
    assert(sameBinding(direct, await read()), 'Direct mode was not confirmed')
    await probe(direct)
  } finally {
    const current = await read()
    if (!rejected && !sameBinding(initial, current)) {
      assert(sameBinding(direct, current), 'Concurrent binding change. Verify mode manually.')
      await change(current, 'project')
      assert(sameBinding({ ...initial, executionRevision: direct.executionRevision + 1 }, await read()),
        'Project restoration was not confirmed')
    }
  }
}

function dws(args) {
  try {
    return JSON.parse(execFileSync('dws', [...args, '--format', 'json'], {
      encoding: 'utf8', timeout: 90_000, stdio: 'pipe',
    }))
  } catch {
    throw Error('DWS failed. Check connectivity, login and current profile. Do not resend blindly.')
  }
}

function events(file, id) {
  const lines = readFileSync(file, 'utf8').split('\n')
  assert(JSON.parse(lines[0]).payload.id === id, 'Wrong Codex log')
  return lines.slice(0, -1).map(line => JSON.parse(line))
    .filter(record => record.type === 'event_msg').map(record => record.payload)
}

async function waitFor(label, test, timeout = 120_000) {
  const deadline = Date.now() + timeout
  do {
    const value = await test()
    if (value) return value
    await delay(1000)
  } while (Date.now() < deadline)
  throw Error(label + ' timed out. Check existing evidence before sending again.')
}

async function main(args) {
  const send = args.length === 1 && args[0] === '--send'
  const verify = args.length === 2 && args[0] === '--verify' && /^[0-9a-f-]{36}$/.test(args[1])
  assert(send || verify || !args.length, 'Usage: live.mjs [--send | --verify RUN_ID]')
  const { requestControl } = await import('../../dist/core/control-client.js')
  const { controlPaths } = await import('../../dist/core/control-protocol.js')
  async function control(command, params = {}) {
    const result = await requestControl({ command, ...params })
    if (!result.ok) throw Object.assign(Error(command + ': ' + result.code), { code: result.code })
    return result.data
  }
  async function read() {
    return one((await control('listBindings')).filter(b =>
      b.session.agent === 'codex' && b.session.sessionId === original), 'binding')
  }

  const initial = await read()
  assert(initial.executionMode === 'project' && initial.projectSessionId &&
    initial.projectSessionId !== original, 'Existing project-mode binding required')
  const status = await control('status')
  assert(status.state === 'running' && status.robots.some(r => r.id === initial.robotId &&
    r.status === 'connected'), 'Robot must be connected')
  const home = controlPaths().directory
  const db = new DatabaseSync(join(home, 'bridge.sqlite'), { readOnly: true })
  const profile = one(dws(['profile', 'list']).profiles.filter(p => p.isCurrent && p.isOrgCurrent), 'current profile')
  const chat = one((await control('listChats')).filter(c => c.type === 'direct' && c.robotId === initial.robotId &&
    c.senders.some(s => s.id === profile.userId)), 'private chat')
  const api = (...args) => dws(['--profile', profile.profile, 'chat', ...args])
  function messages() {
    const result = api('+chat-messages', '--conversation-id', chat.chatId, '--limit', '20', '--no-reactions')
    assert(!result.failedCount && !result.decryptFailedCount && !result.failures?.length, 'Incomplete chat read')
    return result.messages
  }
  const recent = messages()
  const target = peer(chat, recent, profile.userName)
  assert(recent.some(m => m.senderId === target.user &&
    db.prepare('SELECT 1 FROM deliveries WHERE robot_id=? AND message_id=?').get(initial.robotId, m.messageId)),
    'No known Stream message matches the chosen private chat')
  const logs = new Map([
    [original, process.env.CODEX_HOME || join(homedir(), '.codex')],
    [initial.projectSessionId, join(home, 'codex-projects')],
  ].map(([id, root]) => [id, one(globSync(join(root, 'sessions', '**', '*-' + id + '.jsonl')), 'Codex log')]))
  for (const [id, file] of logs) events(file, id)
  console.log('Matched', botName, original, 'project', initial.projectSessionId, 'PID', status.pid)
  if (!send && !verify) {
    console.log('Preflight only. No messages sent.')
    return
  }

  assert(db.prepare('PRAGMA table_info(robot_messages)').all().some(c => c.name === 'origin'), 'Restart the rebuilt bridge')
  const run = verify ? args[1] : randomUUID()
  console.log('Run ID', run)
  const probes = ['project', 'direct'].map(mode => {
    const marker = 'STB-E2E-' + mode + '-' + run
    return { mode, marker, prompt: '这是单聊回显测试。不要使用工具，不要访问文件。只原样回复下面的标记：' + marker,
      thread: mode === 'project' ? initial.projectSessionId : original }
  })
  let interrupted = false
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { interrupted = true })
  const active = db.prepare("SELECT 1 FROM deliveries WHERE session_id=? AND (status IN ('pending','running') OR status LIKE 'shared_%')")
  const idle = () => !active.get(original)

  async function change(binding, mode) {
    if (mode === 'project') await waitFor('idle bridge', idle)
    await control('setExecutionMode', { robotId: binding.robotId, bindingId: binding.id,
      expectedRevision: binding.executionRevision, mode, ...(mode === 'project' && { acceptSharedContext: true }) })
  }
  function delivery(probe) {
    const rows = db.prepare(`SELECT d.id,d.status,d.message_id,m.occurred_at FROM deliveries d JOIN robot_messages m
      ON d.id=m.delivery_id WHERE d.robot_id=? AND d.session_id=? AND m.binding_id=? AND m.direction='in' AND m.text=?`)
      .all(initial.robotId, original, initial.id, probe.prompt)
    if (!rows.length) return
    const entry = one(rows, 'Stream message')
    if (!['running', 'pending'].includes(entry.status)) return entry
  }
  async function submit(probe, binding) {
    assert(!interrupted && sameBinding(binding, await read()) && idle(), 'Cancelled, changed or busy')
    assert(!delivery(probe), 'Marker already used')
    console.log('Sending one', probe.mode, 'private probe')
    try {
      const sent = api('+messages-send', '--as', 'user', '--open-dingtalk-id', target.bot, '--text',
        probe.prompt, '--uuid', randomUUID(), '--yes')
      probe.task = sent.openTaskId || sent.data?.openTaskId
      console.log('DWS', sent.deliveryStatus || sent.data?.deliveryStatus || 'awaiting readback')
    } catch (error) {
      console.warn(error.message)
    }
    // A lost acknowledgement must not cause a second send.
    const entry = await waitFor('Stream delivery', () => delivery(probe))
    console.log(probe.mode, 'delivery', entry.id, entry.status)
    assert(entry.status === 'completed', 'Delivery did not complete: ' + entry.status)
  }

  if (send) {
    await submit(probes[0], initial)
    assert(!interrupted && idle(), 'Cancelled or busy before switching')
    await withDirect(initial, read, change, binding => submit(probes[1], binding))
    console.log('Original binding and project mode restored')
  }

  for (const probe of probes) {
    const { mode, prompt, marker, thread } = probe
    const entry = delivery(probe)
    assert(entry?.status === 'completed', mode + ': missing completed delivery')
    const reply = one(db.prepare(`SELECT text,origin,occurred_at FROM robot_messages
      WHERE binding_id=? AND delivery_id=? AND direction='out'`).all(initial.id, entry.id), 'local reply')
    assert(reply.origin === 'agent' && reply.text === marker, 'Agent reply mismatch')
    const turn = await waitFor('Codex completion', () => turnEvidence(events(logs.get(thread), thread), thread, prompt, marker), 12_000)
    const other = thread === original ? initial.projectSessionId : original
    assert(!events(logs.get(other), other).some(p => p.item?.type === 'UserMessage' &&
      p.item.content.some(part => part.text === prompt)), 'Request reached the other thread')
    if (probe.task) api('+messages-query-send-status', '--open-task-id', probe.task)
    const remote = verify ? replyEvidence(recent, target, prompt, marker)
      : await waitFor('DingTalk readback', () => replyEvidence(messages(), target, prompt, marker), 45_000)
    assert(remote, 'Missing DingTalk evidence in the latest 20 messages')
    assert(remote.incoming.messageId === entry.message_id, 'Stream message ID mismatch')
    console.log(JSON.stringify({ mode, delivery: entry.id, thread, turn, sent: remote.incoming.createTime,
      received: remote.outgoing.createTime, elapsedMs: reply.occurred_at - entry.occurred_at }))
  }
  const expected = { ...initial, executionRevision: initial.executionRevision + (send ? 2 : 0) }
  assert(sameBinding(expected, await read()), 'Final binding mismatch')
  const url = (await control('openWeb')).url
  execFileSync('python3', ['scripts/verification/live-ui.py'], {
    input: JSON.stringify({ url, original, probes: probes.map(({ prompt, marker }) => ({ prompt, marker })) }),
    stdio: ['pipe', 'inherit', 'inherit'], timeout: 60_000,
  })
  console.log('Live E2E passed', run, 'project revision', expected.executionRevision)
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
