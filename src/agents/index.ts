import type { Agent } from '../core/ports.js';
import { codex } from './codex/index.js';
import { claude } from './claude/index.js';
export function agents(items: Agent[] = [codex(), claude()]) {
  const registry = new Map<string, Agent>();
  for (const agent of items) {
    if (!agent.id || registry.has(agent.id)) throw Error('invalid agent registration');
    registry.set(agent.id, agent);
  }
  return registry;
}
