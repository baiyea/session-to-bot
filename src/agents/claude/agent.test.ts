import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createClaudeAgent } from './agent.js';

it('requires a unique idle transcript and verifies replies, permissions and current binding', async () => {
  const root = await mkdtemp(join(tmpdir(), 'claude-test-'));
  const sessionId = '00000000-1111-4222-8333-444444444444';
  const ref = { agent: 'claude' as const, sessionId, cwd: root };
  const transcript = JSON.stringify({ ...ref, type: 'user', message: { content: 'hello' } });
  const signal = new AbortController().signal;
  let active: unknown = [];
  let result: unknown = {
    type: 'result',
    subtype: 'success',
    session_id: sessionId,
    result: 'ok',
    is_error: false,
  };
  const run = vi.fn(async (args: string[], _cwd: string, _input: string, _signal: AbortSignal) =>
    args[0] === 'agents' ? active : result,
  );
  const agent = createClaudeAgent(root, run);
  const execute = (current = () => true) => agent.execute(ref, '--untrusted', signal, current);
  try {
    await mkdir(join(root, 'project'));
    await writeFile(join(root, 'project', sessionId + '.jsonl'), transcript);
    expect(await agent.listSessions()).toMatchObject([{ ...ref, availability: 'available' }]);
    run.mockRejectedValueOnce(Error('CLI unavailable'));
    expect(await agent.listSessions()).toMatchObject([ref]);
    expect(await execute()).toEqual({ status: 'completed', text: 'ok' });
    expect(run.mock.lastCall).toEqual([
      expect.arrayContaining(['--resume', sessionId, '--permission-mode', 'dontAsk']),
      root,
      '--untrusted',
      expect.anything(),
    ]);
    result = { ...(result as object), session_id: 'wrong' };
    expect((await execute()).status).toBe('uncertain');
    result = { ...(result as object), session_id: sessionId, permission_denials: [{}] };
    expect((await execute()).status).toBe('approval_required');
    run.mockClear();
    expect((await execute(() => false)).status).toBe('failed');
    expect((await agent.execute({ ...ref, cwd: tmpdir() }, 'x', signal, () => true)).status).toBe(
      'failed',
    );
    active = [{}];
    expect((await execute()).status).toBe('failed');
    active = [{ sessionId }];
    expect((await execute()).status).toBe('busy');
    active = [];
    expect(run.mock.calls.every(([args]) => args[0] === 'agents')).toBe(true);
    const originalTimeout = AbortSignal.timeout;
    const time = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(ms => (ms === 900000 ? AbortSignal.abort() : originalTimeout(ms)));
    try {
      run
        .mockImplementationOnce(async () => [])
        .mockImplementationOnce(async (_args, _cwd, _text, signal) => {
          signal.throwIfAborted();
          return result;
        });
      expect((await execute()).status).toBe('uncertain');
      expect(time).toHaveBeenCalledWith(900000);
    } finally {
      time.mockRestore();
    }
    run.mockImplementationOnce(async () => []).mockRejectedValueOnce(new Error('private stderr'));
    const interrupted = await execute();
    expect(interrupted.status).toBe('uncertain');
    expect(interrupted.text).not.toContain('private');
    run.mockClear();
    expect((await agent.execute(ref, 'x', AbortSignal.abort(), () => true)).status).toBe('failed');
    await mkdir(join(root, 'copy'));
    await writeFile(join(root, 'copy', sessionId + '.jsonl'), transcript);
    expect((await execute()).status).toBe('failed');
    expect(run.mock.calls.every(([args]) => args[0] === 'agents')).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps invalid Claude configuration isolated from daemon startup', async () => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', 'relative-path');
  try {
    const agent = createClaudeAgent();
    await expect(agent.listSessions()).rejects.toThrow('需要本机绝对路径');
  } finally {
    vi.unstubAllEnvs();
  }
});
