import type { AgentPort } from '../../core/ports.js';
import { createClaudeAgent } from './agent.js';
export function claudePort(agent = createClaudeAgent()): AgentPort {
  return {
    id: 'claude',
    name: 'Claude Code',
    mode: 'claude-resume',
    listSessions: agent.listSessions,
    prepare: () => ({ version: 1 }),
    start: (task, ctx) => agent.execute(task.session, task.text, ctx.signal, ctx.isCurrent),
  };
}
