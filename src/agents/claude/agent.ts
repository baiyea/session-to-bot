import type { ClaudeAdapter, ClaudeResult } from './contracts.js';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  pathDelimiter as delimiter,
  isAbsoluteNative as isAbsolute,
  joinNative as join,
  nativePath,
  type NativePath,
} from './path.js';
import type { SessionSummary } from '../../core/models.js';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const failed: ClaudeResult = {
  status: 'failed',
  text: 'Claude Code 无法续接，请检查本机 CLI、原会话和项目目录。',
};
const uncertain: ClaudeResult = {
  status: 'uncertain',
  text: 'Claude Code 结果未能确认，请先检查原会话，避免重复执行。',
};

function invoke(args: string[], cwd: string, input: string, signal: AbortSignal): Promise<unknown> {
  // Resolve outside the project. Never execute a shim or build a shell command with chat text.
  const file = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const executable = [
    join(nativePath(homedir()), '.local', 'bin'),
    ...(process.env.PATH ?? '').split(delimiter),
  ]
    .filter(isAbsolute)
    .map(path => join(nativePath(path), file))
    .find(path => existsSync(path));
  if (!executable) throw new Error('Claude Code CLI unavailable');
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      args,
      { cwd, signal, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
      (error, output) => {
        if (error) return reject(error);
        try {
          resolve(JSON.parse(output));
        } catch (e) {
          reject(e);
        }
      },
    );
    child.stdin?.on('error', reject).end(input);
  });
}

// Limit reads even for years of large transcripts. Never recurse into subagent logs.
async function summary(path: NativePath, sessionId: string): Promise<SessionSummary | undefined> {
  const handle = await open(path, 'r');
  let cwd: string | undefined, title: string | undefined, custom: string | undefined;
  try {
    const { size } = await handle.stat();
    const chunk = 128 * 1024;
    for (const start of size <= chunk ? [0] : [0, size - chunk]) {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(chunk), 0, chunk, start);
      for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          continue;
        }
        if (row?.sessionId !== sessionId || row.isSidechain) continue;
        if (
          ['user', 'assistant'].includes(row.type) &&
          typeof row.cwd === 'string' &&
          isAbsolute(row.cwd)
        ) {
          if (cwd && cwd !== row.cwd) return;
          cwd = row.cwd;
          if (row.type === 'user' && !row.isMeta && typeof row.message?.content === 'string')
            title ??= row.message.content;
        }
        if (typeof row.aiTitle === 'string') title = row.aiTitle;
        if (typeof row.customTitle === 'string') custom = row.customTitle;
      }
    }
  } finally {
    await handle.close();
  }
  if (!cwd || !(await stat(nativePath(cwd))).isDirectory()) return;
  return {
    agent: 'claude',
    sessionId,
    cwd,
    title: (custom || title || sessionId).trim().slice(0, 120),
    source: 'cli',
  };
}

export function createClaudeAgent(root?: NativePath, run = invoke): ClaudeAdapter {
  async function discover(signal: AbortSignal, only?: string) {
    const projects =
      root ??
      join(
        process.env.CLAUDE_CONFIG_DIR
          ? nativePath(process.env.CLAUDE_CONFIG_DIR)
          : join(nativePath(homedir()), '.claude'),
        'projects',
      );
    const paths = new Map<string, NativePath | null>();
    for (const dir of await readdir(projects, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const project = join(projects, dir.name);
      for (const file of await readdir(project, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
        const id = file.name.slice(0, -6);
        if (!uuid.test(id) || (only && only !== id)) continue;
        paths.set(id, paths.has(id) ? null : join(project, file.name));
      }
    }
    const sessions: SessionSummary[] = [];
    for (const [id, path] of paths) {
      signal.throwIfAborted();
      const item = path && (await summary(path, id).catch(() => undefined));
      if (item) sessions.push(item);
    }
    const active = await run(['agents', '--json'], homedir(), '', signal).catch(e => {
      if (only) throw e;
      return undefined;
    });
    if (!only && !Array.isArray(active)) return sessions;

    if (!Array.isArray(active)) throw new Error('Claude session status unavailable');
    const running = new Set<string>(
      active.map(entry => {
        const id = entry?.sessionId ?? entry?.session_id;
        if (typeof id !== 'string' || !uuid.test(id)) throw new Error('无法识别活动会话');
        return id.toLowerCase();
      }),
    );
    for (const item of sessions)
      item.availability = running.has(item.sessionId.toLowerCase()) ? 'busy' : 'available';
    return sessions;
  }
  return {
    listSessions: () => discover(AbortSignal.timeout(12000)),
    async execute(session, text, signal, current) {
      if (session.agent !== 'claude' || !uuid.test(session.sessionId) || !text.trim() || !current())
        return failed;
      if (/^[!/]/.test(text.trimStart()))
        return { status: 'failed', text: '仅支持普通文本，请在本机执行 Claude Code 命令。' };
      const [target] = await discover(
        AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        session.sessionId,
      ).catch(() => []);
      if (!target || target.cwd !== session.cwd || signal.aborted || !current()) return failed;
      if (target.availability === 'busy')
        return { status: 'busy', text: 'Claude Code 原会话正在使用，请退出该会话后重发。' };
      try {
        const result = (await run(
          [
            '--resume',
            session.sessionId,
            '--print',
            '--output-format',
            'json',
            '--permission-mode',
            'dontAsk',
            '--disable-slash-commands',
          ],
          target.cwd,
          text,
          AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]),
        )) as Record<string, unknown>;
        if (result?.type !== 'result' || result.session_id !== session.sessionId) return uncertain;
        if (Array.isArray(result.permission_denials) && result.permission_denials.length)
          return {
            status: 'approval_required',
            text: 'Claude Code 有操作需要授权，请在本机检查原会话并手动处理。',
          };
        if (
          result.is_error !== false ||
          result.subtype !== 'success' ||
          typeof result.result !== 'string' ||
          !result.result.trim()
        )
          return failed;
        return { status: 'completed', text: result.result };
      } catch {
        return uncertain;
      }
    },
  };
}
