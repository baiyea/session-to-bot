#!/usr/bin/env node
import { CommanderError, Command, Option } from 'commander';
import { version } from '../version.js';
import { requestControl } from '../infrastructure/ipc/control-client.js';
import { ensureDaemon } from '../infrastructure/ipc/daemon-client.js';
import type { ControlRequest, ControlResponse } from '../infrastructure/ipc/control-protocol.js';
import type { BridgeStatus, SessionBinding } from '../core/models.js';

type CliOptions = {
  request?: (request: ControlRequest) => Promise<ControlResponse>;
  launch?: () => Promise<ControlResponse>;
  write?: (text: string) => void;
};

export function createProgram({
  request = requestControl,
  launch = ensureDaemon,
  write = console.log,
}: CliOptions = {}) {
  const program = new Command('session-to-bot');
  program
    .description('本机钉钉、飞书与 Codex / Claude Code 会话桥接')
    .version(version)
    .exitOverride();

  async function result(response: ControlResponse, json = false) {
    if (!response.ok) throw new Error(response.message);
    if (json) write(JSON.stringify(response.data));
    else if (response.data && typeof response.data === 'object' && 'state' in response.data) {
      const status = response.data as BridgeStatus;
      write('桥接状态 · ' + status.state);
      for (const robot of status.robots) write(robot.name + ' · ' + robot.status);
    } else write('操作完成');
  }

  program
    .command('start')
    .description('启动桥接')
    .action(async () => {
      const daemon = await launch();
      if (!daemon.ok) return result(daemon);
      await result(await request({ command: 'start' }));
    });
  program
    .command('stop')
    .description('停止桥接')
    .action(async () => {
      const response = await request({ command: 'stop' });
      await result(
        !response.ok && response.code === 'unavailable'
          ? { ok: true, data: { state: 'stopped', pid: null, robots: [] } }
          : response,
      );
    });
  program
    .command('status')
    .description('查看桥接状态')
    .option('--json', '输出 JSON')
    .action(async ({ json }) => {
      const response = await request({ command: 'status' });
      await result(
        !response.ok && response.code === 'unavailable'
          ? { ok: true, data: { state: 'stopped', pid: null, robots: [] } }
          : response,
        json,
      );
    });
  program
    .command('bind')
    .description('绑定机器人与 Codex / Claude Code 会话')
    .requiredOption('--robot <id>')
    .requiredOption('--session <id>')
    .addOption(new Option('--agent <name>').choices(['codex', 'claude']).default('codex'))
    .action(async options => {
      await result(
        await request({
          command: 'bind',
          binding: {
            robotId: options.robot,
            session: { agent: options.agent, sessionId: options.session },
          },
        }),
      );
    });
  program
    .command('unbind')
    .description('解除机器人与会话的绑定')
    .requiredOption('--robot <id>')
    .action(async options => {
      await result(await request({ command: 'unbind', robotId: options.robot }));
    });
  program
    .command('execution-mode')
    .description('查看会话执行状态')
    .requiredOption('--robot <id>')
    .action(async ({ robot }) => {
      const response = await request({ command: 'listBindings' });
      if (!response.ok) return result(response);
      const binding = (response.data as SessionBinding[]).find(entry => entry.robotId === robot);
      if (!binding) throw new Error('机器人尚未绑定会话。');
      await result(await request({ command: 'getSessionWorkspace', key: binding.session }), true);
    });
  return program;
}

if (import.meta.main) {
  void createProgram()
    .parseAsync()
    .catch(error => {
      if (error instanceof CommanderError) {
        process.exitCode = error.exitCode;
        return;
      }
      console.error(error instanceof Error ? error.message : '管理命令失败');
      process.exitCode = 1;
    });
}
