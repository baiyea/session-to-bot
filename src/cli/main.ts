#!/usr/bin/env node
import { pathToFileURL } from 'node:url'
import { CommanderError, Command } from 'commander'
import { requestControl } from '../core/control-client.js'
import { ensureDaemon } from '../core/daemon-client.js'
import type { ControlRequest, ControlResponse } from '../core/control-protocol.js'
import type { BridgeStatus } from '../core/contracts.js'

type CliOptions = {
  request?: (request: ControlRequest) => Promise<ControlResponse>
  launch?: () => Promise<ControlResponse>
  write?: (text: string) => void
}

export function createProgram({ request = requestControl, launch = ensureDaemon, write = console.log }: CliOptions = {}) {
  const program = new Command('session-to-bot')
  program.description('本机钉钉与 Codex 会话桥接').version('0.1.0').exitOverride()

  async function result(response: ControlResponse, json = false) {
    if (!response.ok) throw new Error(response.message)
    if (json) write(JSON.stringify(response.data))
    else if (response.data && typeof response.data === 'object' && 'state' in response.data) {
      const status = response.data as BridgeStatus
      write('桥接状态 · ' + status.state)
      for (const robot of status.robots) write(robot.name + ' · ' + robot.status)
    } else write('操作完成')
  }

  program.command('start').description('启动桥接').action(async () => {
    const daemon = await launch()
    if (!daemon.ok) return result(daemon)
    await result(await request({ command: 'start' }))
  })
  program.command('stop').description('停止桥接').action(async () => {
    const response = await request({ command: 'stop' })
    await result(!response.ok && response.code === 'unavailable'
      ? { ok: true, data: { state: 'stopped', pid: null, robots: [] } } : response)
  })
  program.command('status').description('查看桥接状态').option('--json', '输出 JSON').action(async ({ json }) => {
    const response = await request({ command: 'status' })
    await result(!response.ok && response.code === 'unavailable'
      ? { ok: true, data: { state: 'stopped', pid: null, robots: [] } } : response, json)
  })
  program.command('bind').description('绑定聊天与 Codex 会话')
    .requiredOption('--robot <id>').requiredOption('--chat <id>').requiredOption('--session <id>')
    .option('--allow-sender <id...>', '允许触发群聊机器人的成员 ID').action(async options => {
      await result(await request({ command: 'bind', binding: {
        chat: { robotId: options.robot, chatId: options.chat },
        session: { agent: 'codex', sessionId: options.session },
        allowedSenderIds: options.allowSender ?? [],
      } }))
    })
  program.command('unbind').description('解除聊天绑定')
    .requiredOption('--robot <id>').requiredOption('--chat <id>').action(async options => {
      await result(await request({ command: 'unbind', chat: { robotId: options.robot, chatId: options.chat } }))
    })
  return program
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void createProgram().parseAsync().catch(error => {
    if (error instanceof CommanderError) { process.exitCode = error.exitCode; return }
    console.error(error instanceof Error ? error.message : '管理命令失败')
    process.exitCode = 1
  })
}
