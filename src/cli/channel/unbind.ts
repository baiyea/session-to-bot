import type { Command } from 'commander';
import type { Run } from '../main.js';
export function unbind(channel: Command, run: Run) {
  channel
    .command('unbind')
    .requiredOption('--robot <id>')
    .option('--binding <id>')
    .action(o =>
      run({ command: 'channel.unbind', data: { robotId: o.robot, bindingId: o.binding } }),
    );
}
