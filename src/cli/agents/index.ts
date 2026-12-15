import type { Command } from 'commander';
import type { Run } from '../main.js';
export function agentCommands(cli: Command, run: Run) {
  const agents = cli.command('agents');
  agents
    .command('list')
    .option('--json')
    .action(o => run({ command: 'agents.list' }, o.json));
  const session = agents.command('session');
  session
    .command('list')
    .requiredOption('--agent <id>')
    .option('--json')
    .action(o => run({ command: 'agents.session.list', data: { agent: o.agent } }, o.json));
  session
    .command('show')
    .requiredOption('--agent <id>')
    .requiredOption('--session <id>')
    .option('--json')
    .action(o =>
      run(
        { command: 'agents.session.show', data: { agent: o.agent, sessionId: o.session } },
        o.json,
      ),
    );
}
