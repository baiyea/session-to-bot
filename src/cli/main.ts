#!/usr/bin/env node
import { CommanderError, Command } from 'commander';
import { version } from '../version.js';
import { requestControl } from '../core/backend/ipc/client.js';
import type { Data, Request, Response } from '../core/commands.js';
import { bind } from './channel/bind.js';
import { unbind } from './channel/unbind.js';
import { robotCommands, askTerminal } from './channel/robot/index.js';
import { agentCommands } from './agents/index.js';
import { openAdminBrowser } from '../tray/browser.js';
export type Run = (r: Request, json?: boolean) => Promise<void>;
type Options = {
  request?: (request: Request) => Promise<Response>;
  write?: (line: string) => void;
  ask?: typeof askTerminal;
  open?: (url: string) => Promise<void>;
};
export function createProgram({
  request = requestControl,
  write = console.log,
  ask = askTerminal,
  open = openAdminBrowser,
}: Options = {}) {
  const cli = new Command('stb').version(version).exitOverride().description('本机会话桥接');
  async function call<R extends Request>(r: R): Promise<Data<R['command']>> {
    const result = await request(r);
    if (!result.ok) throw new Error(result.code + ' · ' + result.message);
    return result.data as Data<R['command']>;
  }
  const run: Run = async (r, json = false) => {
    const value = await call(r);
    write(
      json ? JSON.stringify(value) : value === null ? '操作完成' : JSON.stringify(value, null, 2),
    );
  };
  for (const command of ['start', 'stop', 'status'] as const)
    cli
      .command(command)
      .option('--json')
      .action(o => run({ command }, o.json));
  cli
    .command('daemon')
    .command('shutdown')
    .action(() => run({ command: 'daemon.shutdown' }));
  cli
    .command('web')
    .command('open')
    .action(async () => open((await call({ command: 'web.open' })).url));
  const channel = cli.command('channel');
  channel
    .command('list')
    .option('--json')
    .action(o => run({ command: 'channel.list' }, o.json));
  bind(channel, run);
  unbind(channel, run);
  channel
    .command('binding')
    .command('list')
    .option('--json')
    .action(o => run({ command: 'channel.binding.list' }, o.json));
  channel
    .command('message')
    .command('list')
    .requiredOption('--robot <id>')
    .option('--before <cursor>', 'JSON 游标')
    .option('--limit <n>')
    .option('--json')
    .action(o =>
      run(
        {
          command: 'channel.message.list',
          data: {
            robotId: o.robot,
            before: o.before ? JSON.parse(o.before) : undefined,
            limit: o.limit ? Number(o.limit) : undefined,
          },
        },
        o.json,
      ),
    );
  robotCommands(channel, run, call, write, ask);
  agentCommands(cli, run);
  return cli;
}
if (import.meta.main)
  createProgram()
    .parseAsync()
    .catch(e => {
      if (e instanceof CommanderError) {
        process.exitCode = e.exitCode;
        return;
      }
      console.error(e instanceof SyntaxError ? 'JSON 格式错误' : e.message);
      process.exitCode = 1;
    });
