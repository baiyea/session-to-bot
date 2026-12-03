#!/usr/bin/env node
import { CommanderError, Command, Option } from 'commander'
import { version } from '../version.js'
import { requestControl } from '../core/control-client.js'
import { ensureDaemon } from '../core/daemon-client.js'
import type { ControlRequest, ControlResponse } from '../core/control-protocol.js'
import type { BridgeStatus, ExecutionMode, SessionBinding } from '../core/contracts.js'

type CliOptions = {
  request?: (request: ControlRequest) => Promise<ControlResponse>
  launch?: () => Promise<ControlResponse>
  write?: (text: string) => void
}

export function createProgram({ request = requestControl, launch = ensureDaemon, write = console.log }: CliOptions = {}) {
  const program = new Command('session-to-bot')
  program.description('本机钉钉与 Codex 会话桥接').version(version).exitOverride()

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
  program.command('bind').description('绑定机器人与 Codex 会话')
    .requiredOption('--robot <id>').requiredOption('--session <id>').action(async options => {
      await result(await request({ command: 'bind', binding: {
        robotId: options.robot, session: { agent: 'codex', sessionId: options.session },
      } }))
    })
  program.command('unbind').description('解除机器人与会话的绑定')
    .requiredOption('--robot <id>').action(async options => {
      await result(await request({ command: 'unbind', robotId: options.robot }))
    })
  program.command('execution-mode').description('查看或切换绑定的执行方式')
    .requiredOption('--robot <id>')
    .addOption(new Option('--mode <mode>').choices(['direct', 'desktop-queue', 'project']))
    .option('--accept-shared-context', '确认机器人可用范围内的成员可以共享会话上下文')
    .action(async ({ robot, mode, acceptSharedContext }: { robot: string; mode?: ExecutionMode; acceptSharedContext?: boolean }) => {
      if (mode && mode !== 'direct' && !acceptSharedContext) throw new Error('请使用 --accept-shared-context 确认共享范围。')
      const response = await request({ command: 'listBindings' })
      if (!response.ok) return result(response)
      const binding = (response.data as SessionBinding[]).find(entry => entry.robotId === robot)
      if (!binding) throw new Error('机器人尚未绑定会话。')
      if (!mode) return result(await request({ command: 'getSessionWorkspace', key: binding.session }), true)
      await result(await request({ command: 'setExecutionMode', robotId: robot, bindingId: binding.id,
        expectedRevision: binding.executionRevision, mode, ...(acceptSharedContext ? { acceptSharedContext: true } : {}) }), true)
    })
  program.command('project-send').description('向项目会话发送本机消息')
    .requiredOption('--session <id>').requiredOption('--text <text>')
    .action(async ({ session, text }) => {
      await result(await request({ command: 'runProjectTurn', key: { agent: 'codex', sessionId: session }, text }), true)
    })
  return program
}

if (import.meta.main) {
  void createProgram().parseAsync().catch(error => {
    if (error instanceof CommanderError) { process.exitCode = error.exitCode; return }
    console.error(error instanceof Error ? error.message : '管理命令失败')
    process.exitCode = 1
  })
}
