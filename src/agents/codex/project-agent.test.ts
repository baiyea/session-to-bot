import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { nativePath } from '../../lib/path.js';
import { createProjectAgent } from './project-agent.js';

let root: string;
let sessions: string;
let source: string;
let agent: ReturnType<typeof createProjectAgent>;
const session = { agent: 'codex' as const, cwd: process.cwd(), sessionId: 'original' };
const file = 'rollout-original.jsonl';

// Only replace Codex RPC. The source checks, snapshot and import use real files.
vi.mock('./app-server.js', () => ({
  openAppServer: () => ({
    async request(method: string) {
      switch (method) {
        case 'initialize':
          return {};
        case 'thread/read':
          return { thread: { id: session.sessionId, cwd: session.cwd, path: source } };
        case 'account/read':
          return { account: {} };
        case 'thread/fork':
          return {
            thread: {
              id: 'fork',
              cwd: session.cwd,
              path: join(root, 'project', 'sessions', 'fork.jsonl'),
            },
          };
        default:
          throw new Error(method);
      }
    },
    notify() {},
    close() {},
  }),
}));

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'stb-import-')));
  vi.stubEnv('CODEX_HOME', root);
  sessions = join(root, 'sessions');
  await mkdir(sessions);
  agent = createProjectAgent('codex', nativePath(join(root, 'project')));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await agent.close();
  await rm(root, { recursive: true, force: true });
});

it('imports the original session from a nested directory', async () => {
  await mkdir(join(sessions, 'day'));
  source = join(sessions, 'day', file);
  await writeFile(source, '{}\n');
  expect(await agent.fork(session)).toBe('fork');
  expect(await readFile(join(root, 'project', 'sessions', 'day', file), 'utf8')).toBe('{}\n');
});

it('does not write a snapshot through a linked project directory', async () => {
  const outside = join(root, 'outside');
  const project = join(root, 'project');
  await mkdir(outside);
  await mkdir(project, { mode: 0o700 });
  await symlink(
    outside,
    join(project, 'sessions'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  source = join(sessions, file);
  await writeFile(source, '{}\n');
  await expect(agent.fork(session)).rejects.toThrow('项目会话路径不匹配');
  await expect(readFile(join(outside, file))).rejects.toMatchObject({ code: 'ENOENT' });
});

const kinds =
  process.platform === 'win32'
    ? (['junction', 'file', 'dir'] as const)
    : (['file', 'dir'] as const);
it.for(kinds)(
  'rejects a %s link to a session outside the original directory',
  async (kind, ctx) => {
    const outside = join(root, 'sessions-other');
    await mkdir(outside);
    await writeFile(join(outside, file), '{}\n');
    const link = join(sessions, kind === 'file' ? file : 'day');
    try {
      await symlink(kind === 'file' ? join(outside, file) : outside, link, kind);
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        kind === 'junction' ||
        process.env.STB_REQUIRE_SYMLINKS === '1' ||
        (error as NodeJS.ErrnoException).code !== 'EPERM'
      )
        throw error;
      return ctx.skip(`Windows denied creation of ${kind} symlink (EPERM)`);
    }
    source = kind === 'file' ? link : join(link, file);
    await expect(agent.fork(session)).rejects.toThrow('原会话路径不匹配');
  },
);
