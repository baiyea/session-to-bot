import { homedir } from 'node:os';
import { join } from 'node:path';
import { open, readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { Agent } from '../../core/ports.js';
import type { Session } from '../../core/models.js';
import { codexPort } from './adapter.js';
import { createDesktopQueue } from './desktop-queue.js';

async function discover(root: string) {
  const names = new Map<string, string>();
  const index = await readFile(join(root, 'session_index.jsonl'), 'utf8').catch(() => '');
  for (const line of index.split('\n')) {
    try {
      const item = JSON.parse(line);
      if (typeof item.thread_name === 'string') names.set(item.id, item.thread_name);
    } catch {
      continue;
    }
  }
  const dir = join(root, 'sessions');
  const sessions: Session[] = [];
  const files = await readdir(dir, { recursive: true }).catch(e => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  for (const file of files.sort().reverse()) {
    if (!/(^|[\\/])rollout-[^\\/]+\.jsonl$/.test(file)) continue;
    const handle = await open(join(dir, file), 'r');
    try {
      const bytes = Buffer.alloc(128 * 1024);
      const { bytesRead } = await handle.read(bytes);
      const first = bytes.toString('utf8', 0, bytesRead).split('\n', 1)[0];
      let row;
      try {
        row = JSON.parse(first);
      } catch {
        continue;
      }
      const meta = row?.payload;
      if (
        row?.type !== 'session_meta' ||
        typeof meta?.id !== 'string' ||
        typeof meta.cwd !== 'string' ||
        meta.source?.subagent
      )
        continue;
      sessions.push({ id: meta.id, cwd: meta.cwd, name: names.get(meta.id) || meta.id });
    } finally {
      await handle.close();
    }
  }
  return sessions;
}
export function codex(
  root = process.env.CODEX_HOME || join(homedir(), '.codex'),
  queue = createDesktopQueue(),
): Agent {
  const port = codexPort({ listSessions: async () => [] }, queue);
  async function getSession(id: string) {
    const found = (await discover(root)).find(s => s.id === id);
    if (!found) throw Object.assign(Error('会话不存在'), { code: 'session_missing' });
    return found;
  }
  return {
    id: 'codex',
    name: 'Codex',
    listSessions: () => discover(root),
    getSession,
    async sendMessage(id, text) {
      try {
        const s = await getSession(id),
          attemptId = randomUUID();
        const result = await port.start(
          {
            attemptId,
            text,
            session: { agent: 'codex', sessionId: id, cwd: s.cwd! },
            checkpoint: port.prepare(attemptId),
          },
          {
            signal: AbortSignal.timeout(31 * 60000),
            isCurrent: () => true,
            saveCheckpoint: () => {},
          },
        );
        return result.status === 'completed'
          ? { success: true, text: result.text }
          : { success: false, code: result.status, message: result.text };
      } catch {
        return { success: false, code: 'failed', message: 'Codex 执行失败，请检查原会话。' };
      }
    },
  };
}
