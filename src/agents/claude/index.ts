import type { Agent } from '../../core/ports.js';
import { createClaudeAgent } from './agent.js';
export function claude(adapter = createClaudeAgent()): Agent {
  const busy = new Set<string>();
  async function listSessions() {
    return (await adapter.listSessions()).map(s => ({
      id: s.sessionId,
      name: s.title || s.sessionId,
      cwd: s.cwd,
      availability: s.availability,
      source: s.source,
    }));
  }
  async function getSession(id: string) {
    const found = (await listSessions()).find(s => s.id === id);
    if (!found) throw Object.assign(Error('会话不存在'), { code: 'session_missing' });
    return found;
  }
  return {
    id: 'claude',
    name: 'Claude Code',
    listSessions,
    getSession,
    async sendMessage(id, text) {
      if (busy.has(id)) return { success: false, code: 'busy', message: '会话正在使用。' };
      busy.add(id);
      try {
        const session = await getSession(id);
        const result = await adapter.execute(
          { agent: 'claude', sessionId: id, cwd: session.cwd },
          text,
          AbortSignal.timeout(16 * 60000),
          () => true,
        );
        return result.status === 'completed'
          ? { success: true, text: result.text }
          : { success: false, code: result.status, message: result.text };
      } catch {
        return { success: false, code: 'failed', message: 'Claude Code 执行失败，请检查原会话。' };
      } finally {
        busy.delete(id);
      }
    },
  };
}
