import type { Command } from 'commander';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Writable } from 'node:stream';
import QRCode from 'qrcode';
import type { Run } from '../../main.js';
import type { Data, Request } from '../../../core/commands.js';

export async function askTerminal(label: string, secret: boolean, signal: AbortSignal) {
  if (!process.stdin.isTTY) throw Error('需要交互终端或 --config 文件');
  process.stderr.write(label + ' > ');
  const output = secret
    ? new Writable({
        write(_chunk, _enc, done) {
          done();
        },
      })
    : process.stderr;
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  const stop = new AbortController();
  rl.on('SIGINT', () => stop.abort());
  try {
    return (await rl.question('', { signal: AbortSignal.any([signal, stop.signal]) })).trim();
  } finally {
    rl.close();
    if (secret) process.stderr.write('\n');
  }
}
type Call = <R extends Request>(r: R) => Promise<Data<R['command']>>;
export function robotCommands(
  parent: Command,
  run: Run,
  call: Call,
  write: (s: string) => void,
  ask: typeof askTerminal,
) {
  const robot = parent.command('robot');
  robot
    .command('list')
    .option('--json')
    .action(o => run({ command: 'channel.robot.list' }, o.json));
  for (const op of ['show', 'remove', 'test'] as const)
    robot
      .command(op)
      .requiredOption('--robot <id>')
      .option('--json')
      .action(o => run({ command: `channel.robot.${op}`, data: { robotId: o.robot } }, o.json));
  for (const op of ['add', 'update'] as const) {
    const cmd = robot
      .command(op)
      .requiredOption('--platform <id>')
      .option('--config <file>')
      .option('--json');
    if (op === 'update') cmd.requiredOption('--robot <id>');
    cmd.action(async o => {
      const platform = o.platform;
      const desc = (await call({ command: 'channel.list' })).find(c => c.id === platform);
      if (!desc) throw Error('未启用该平台');
      const stop = new AbortController();
      const abort = () => stop.abort();
      process.once('SIGINT', abort);
      let ticket: string | undefined;
      try {
        const input: Record<string, unknown> = o.config
          ? JSON.parse(await readFile(o.config, 'utf8'))
          : {};
        if (!o.config)
          for (const field of desc.fields) {
            const v = await ask(field.label, field.sensitive, stop.signal);
            if (v || field.required) input[field.key] = v;
          }
        stop.signal.throwIfAborted();
        let step =
          op === 'add'
            ? await call({ command: 'channel.robot.add', data: { platform, input } })
            : await call({
                command: 'channel.robot.update',
                data: { platform, robotId: o.robot, input },
              });
        while (step.state === 'waiting' || step.state === 'pin_required') {
          const { id, url } = step;
          if (!ticket) {
            ticket = id;
            const code = await QRCode.toString(url, { type: 'terminal', small: true });
            if (o.json) process.stderr.write(code);
            else write(code);
          }
          stop.signal.throwIfAborted();
          if (step.state === 'pin_required')
            step = await call({
              command: 'auth.pin',
              data: { id, pin: await ask('验证码', true, stop.signal) },
            });
          else {
            await delay(1000, undefined, { signal: stop.signal });
            step = await call({ command: 'auth.status', data: { id } });
          }
        }
        ticket = undefined;
        if (step.state !== 'success') throw Error('message' in step ? step.message : '授权失败');
        write(JSON.stringify(step.robot, null, o.json ? 0 : 2));
      } finally {
        process.off('SIGINT', abort);
        if (ticket) await call({ command: 'auth.cancel', data: { id: ticket } }).catch(() => {});
      }
    });
  }
}
