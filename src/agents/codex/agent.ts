import { nativePath, sameNativePath, type NativePath } from '../../lib/path.js';
import { version } from '../../version.js';
import { setTimeout as delay } from 'node:timers/promises';
import type { AgentAdapter, SessionSummary, TurnResult } from '../../core/contracts.js';
import { CodexActiveWriterError, openAppServer, type Rpc } from './app-server.js';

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
type TurnEvent = {
  threadId?: string;
  turnId?: string;
  item?: { type: string; text?: string; phase?: string | null };
  turn?: { id: string; status: string };
};

export const projectPermission = 'stb-project-readonly';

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
  project = false,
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

    async continueSession(session, text, signal) {
      if (signal.aborted) return { kind: 'interrupted' };
      let cwd: NativePath;
      try {
        cwd = nativePath(session.cwd);
      } catch {
        return { kind: 'session_unavailable' };
      }
      const rpc = createRpc(executable);
      let turnId: string | undefined;
      let needsApproval = false;
      let finalText = '';
      let lastText = '';
      let settled = false;
      let turnResult: (result: TurnResult) => void = () => {};
      const done = new Promise<TurnResult>(resolveResult => {
        turnResult = resolveResult;
      });
      const earlyEvents: Array<[unknown, TurnEvent]> = [];
      const settle = (result: TurnResult) => {
        if (settled) return;
        settled = true;
        turnResult(result);
      };
      const inspect = (method: unknown, event: TurnEvent) => {
        if (event.threadId !== session.sessionId) return;
        if (method !== 'turn/completed' && method !== 'item/completed') return;
        if (!turnId) {
          earlyEvents.push([method, event]);
          return;
        }
        if ((event.turn?.id ?? event.turnId) !== turnId) return;
        if (method === 'item/completed' && event.item?.type === 'agentMessage' && event.item.text) {
          if (event.item.phase === 'final_answer') finalText = event.item.text;
          if (!event.item.phase) lastText = event.item.text;
        }
        if (method === 'turn/completed') {
          if (needsApproval) settle({ kind: 'approval_required' });
          else if (event.turn?.status === 'completed' && (finalText || lastText))
            settle({ kind: 'completed', text: finalText || lastText });
          else if (event.turn?.status === 'interrupted') settle({ kind: 'interrupted' });
          else settle({ kind: 'failed' });
        }
      };
      const interrupt = async () => {
        if (turnId) {
          await Promise.race([
            rpc.request('turn/interrupt', { threadId: session.sessionId, turnId }).catch(() => {}),
            delay(1_000, undefined, { ref: false }),
          ]);
        }
      };
      const abort = () => {
        settle({ kind: 'interrupted' });
        if (!turnId) rpc.close();
      };
      rpc.onClose(() => settle({ kind: signal.aborted ? 'interrupted' : 'failed' }));
      rpc.onMessage(message => {
        const { id, method } = message;
        if (typeof id === 'number' || typeof id === 'string') {
          needsApproval = true;
          if (
            method === 'item/commandExecution/requestApproval' ||
            method === 'item/fileChange/requestApproval'
          ) {
            rpc.respond(id, { decision: 'decline' });
          } else if (method === 'item/permissions/requestApproval') {
            rpc.respond(id, { permissions: {}, scope: 'turn' });
          } else {
            rpc.reject(id);
          }
          if (turnId) settle({ kind: 'approval_required' });
          return;
        }
        if (message.params && typeof message.params === 'object')
          inspect(method, message.params as TurnEvent);
      });
      signal.addEventListener('abort', abort, { once: true });
      const timeout = setTimeout(abort, 30 * 60_000);
      timeout.unref();
      try {
        if (!project) await initializeCodex(rpc);
        let resumed: { thread: RemoteThread };
        try {
          const loaded =
            project &&
            (
              (await rpc.request('thread/loaded/list', { limit: 100 })) as { data: string[] }
            ).data.includes(session.sessionId);
          resumed = loaded
            ? ((await rpc.request('thread/read', {
                threadId: session.sessionId,
                includeTurns: false,
              })) as typeof resumed)
            : ((await rpc.request('thread/resume', {
                threadId: session.sessionId,
                excludeTurns: true,
                ...(project
                  ? {
                      cwd,
                      runtimeWorkspaceRoots: [cwd],
                      approvalPolicy: 'never',
                      permissions: projectPermission,
                    }
                  : {
                      approvalPolicy: 'on-request',
                      approvalsReviewer: 'user',
                      sandbox: 'workspace-write',
                    }),
              })) as typeof resumed);
        } catch (error) {
          if (signal.aborted) return { kind: 'interrupted' };
          return {
            kind:
              error instanceof CodexActiveWriterError ? 'session_in_use' : 'session_unavailable',
          };
        }
        let resumedCwd: NativePath;
        try {
          resumedCwd = nativePath(resumed.thread.cwd);
        } catch {
          return { kind: 'session_unavailable' };
        }
        if (
          resumed.thread.id !== session.sessionId ||
          resumed.thread.status?.type === 'active' ||
          !sameNativePath(resumedCwd, cwd)
        )
          return { kind: 'session_unavailable' };
        const started = (await rpc.request('turn/start', {
          threadId: session.sessionId,
          input: [{ type: 'text', text, text_elements: [] }],
          ...(project
            ? { cwd, approvalPolicy: 'never', permissions: projectPermission }
            : {
                approvalPolicy: 'on-request',
                approvalsReviewer: 'user',
                sandboxPolicy: {
                  type: 'workspaceWrite',
                  writableRoots: [],
                  networkAccess: false,
                  excludeTmpdirEnvVar: true,
                  excludeSlashTmp: true,
                },
              }),
        })) as { turn: { id: string } };
        turnId = started.turn.id;
        if (needsApproval) settle({ kind: 'approval_required' });
        for (const [method, event] of earlyEvents) inspect(method, event);
        const result = await done;
        if (result.kind === 'interrupted' || result.kind === 'approval_required') await interrupt();
        return result;
      } catch {
        return { kind: signal.aborted ? 'interrupted' : 'failed' };
      } finally {
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        if (!project || signal.aborted) rpc.close();
        else {
          rpc.onMessage(() => {});
          rpc.onClose(() => {});
        }
      }
    },
  };
}
