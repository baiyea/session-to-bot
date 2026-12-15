import type { Command } from 'commander';
import type { Run } from '../main.js';
export function bind(channel: Command, run: Run) {
  channel
    .command('bind')
    .requiredOption('--robot <id>')
    .requiredOption('--agent <id>')
    .requiredOption('--session <id>')
    .option('--json')
    .action(o =>
      run(
        {
          command: 'channel.bind',
          data: { robotId: o.robot, agent: o.agent, sessionId: o.session },
        },
        o.json,
      ),
    );
}
