import { version } from '../../version.js';
import type { AgentAdapter, SessionSummary } from '../../core/contracts.js';
import { openAppServer, type Rpc } from './app-server.js';

type RemoteThread = {
  id: string;
  cwd: string;
  name?: string | null;
  preview?: string;
  status?: { type: string };
  ephemeral?: boolean;
  source?: unknown;
  originator?: string;
};
export async function initializeCodex(rpc: Rpc, experimental = false) {
  await rpc.request('initialize', {
    clientInfo: { name: 'session_to_bot', title: 'Session to Bot', version },
    ...(experimental ? { capabilities: { experimentalApi: true } } : {}),
  });
  rpc.notify('initialized');
}

export function createCodexAgent(
  executable: string,
  createRpc: (executable: string) => Rpc = openAppServer,
): AgentAdapter {
  return {
    async listSessions({ includeActive = false } = {}) {
      const rpc = createRpc(executable);
      const sessions: SessionSummary[] = [];
      try {
        await initializeCodex(rpc);
        let cursor: string | null = null;
        const visited = new Set<string>();
        do {
          const page = (await rpc.request('thread/list', {
            cursor,
            limit: 100,
            currentAccountOnly: true,
            sortKey: 'updated_at',
            sourceKinds: ['cli', 'vscode', 'appServer', 'unknown'],
          })) as { data: RemoteThread[]; nextCursor: string | null };
          for (const thread of page.data) {
            if (
              thread.ephemeral ||
              !thread.cwd ||
              (!includeActive && thread.status?.type === 'active')
            )
              continue;
            const session: SessionSummary = {
              agent: 'codex',
              sessionId: thread.id,
              cwd: thread.cwd,
              title: thread.name || thread.preview || thread.id,
            };
            if (includeActive) {
              session.availability =
                thread.status?.type === 'active'
                  ? 'busy'
                  : thread.status?.type === 'systemError'
                    ? 'unavailable'
                    : 'available';
              if (thread.originator === 'Codex Desktop') session.source = 'desktop';
              else if (thread.source === 'cli') session.source = 'cli';
            }
            sessions.push(session);
          }
          cursor = page.nextCursor;
          if (!cursor || visited.has(cursor)) break;
          visited.add(cursor);
        } while (true);
        return sessions;
      } finally {
        rpc.close();
      }
    },
  };
}
