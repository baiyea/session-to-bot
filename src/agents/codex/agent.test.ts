import { describe, expect, it } from 'vitest';
import { createCodexAgent } from './agent.js';

const session = { agent: 'codex' as const, sessionId: 'existing-session', cwd: process.cwd() };
function fixture(mode: string, rows?: unknown[]) {
  const agent = createCodexAgent('codex', () => ({
    async request(method) {
      if (method === 'initialize') return {};
      expect(method).toBe('thread/list');
      return {
        data: rows ?? [
          {
            id: session.sessionId,
            name: 'Saved session',
            cwd: session.cwd,
            status: { type: mode },
          },
        ],
        nextCursor: null,
      };
    },
    notify() {},
    respond() {},
    reject() {},
    onMessage() {},
    onClose() {},
    close() {},
  }));
  return { agent };
}

describe('Codex agent', () => {
  it('exposes active sessions in the workspace while keeping them out of the binding picker', async () => {
    const { agent } = fixture('active');
    expect(await agent.listSessions()).toEqual([]);
    expect(await agent.listSessions({ includeActive: true })).toEqual([
      { ...session, title: 'Saved session', availability: 'busy' },
    ]);
  });

  it('reports workspace directories and distinguishes desktop from terminal sessions with explicit provenance', async () => {
    const { agent } = fixture('complete', [
      { id: 'desktop', cwd: '/work/desktop', source: 'vscode', originator: 'Codex Desktop' },
      { id: 'terminal', cwd: '/work/terminal', source: 'cli' },
      { id: 'editor', cwd: '/work/editor', source: 'vscode', originator: 'VS Code' },
    ]);
    const rows = await agent.listSessions({ includeActive: true });
    expect(rows.map(({ sessionId, cwd, source }) => ({ sessionId, cwd, source }))).toEqual([
      { sessionId: 'desktop', cwd: '/work/desktop', source: 'desktop' },
      { sessionId: 'terminal', cwd: '/work/terminal', source: 'cli' },
      { sessionId: 'editor', cwd: '/work/editor', source: undefined },
    ]);
  });
});
