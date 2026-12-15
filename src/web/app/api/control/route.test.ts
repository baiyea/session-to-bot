import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';
import { requestControl } from '../../../../infrastructure/ipc/control-client';

vi.mock('../../../admin-session', () => ({ currentAdminAuth: () => ({ authorize: () => 200 }) }));
vi.mock('../../../../infrastructure/ipc/control-client', () => ({
  requestControl: vi.fn(async () => ({ ok: true })),
}));

const key = { agent: 'codex', sessionId: 'original' };
const post = (command: unknown) =>
  POST(
    new Request('http://127.0.0.1/api/control', {
      method: 'POST',
      body: JSON.stringify(command),
    }),
  );

beforeEach(() => vi.clearAllMocks());

it.each([
  { command: 'runProjectTurn', key, text: 'example' },
  { command: 'unbind', robotId: 'bot' },
  { command: 'openWeb' },
  { command: 'shutdown' },
  { command: 'pauseUpgrade', token: '1'.repeat(64) },
  { command: 'upgradeHealth', token: '1'.repeat(64) },
  { command: 'shutdownUpgrade', token: '1'.repeat(64) },
  { command: 'resumeUpgrade', token: '1'.repeat(64), wasRunning: true },
  { command: 'bind', binding: { robotId: 'bot', session: key, expectedCwd: 12 } },
  { command: 'bind', binding: { robotId: 'bot', session: key, replace: { id: 'old' } } },
])('rejects $command outside the browser contract', async command => {
  expect((await post(command)).status).toBe(400);
  expect(requestControl).not.toHaveBeenCalled();
});

it.each([
  { command: 'unbind', robotId: 'bot', bindingId: 'confirmed' },
  { command: 'bind', binding: { robotId: 'bot', session: key, expectedCwd: '/project' } },
  { command: 'listRobotMessages', key },
])('forwards authorized $command', async command => {
  const result = await post(command);
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(requestControl).toHaveBeenCalledWith(command);
});
