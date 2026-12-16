import { it, expect } from 'vitest';
import { controlRequest, responses } from './commands.js';
it('requires exact commands and binding fields', () => {
  const bind = {
    command: 'channel.bind',
    data: { robotId: 'R1', agent: 'codex', sessionId: 'S1' },
  };
  expect(controlRequest.safeParse(bind).success).toBe(true);
  for (const input of [
    { ...bind, data: { agent: 'codex' } },
    { command: 'channel.provision' },
    { command: 'status', data: {} },
    { command: '--version' },
  ])
    expect(controlRequest.safeParse(input).success).toBe(false);
});
it('validates response per command and excludes private data', () => {
  const data = { id: 'R', channelId: 'c', name: 'demo', status: 'connected' };
  const schema = responses['channel.robot.show'];
  expect(schema.safeParse({ ok: true, data }).success).toBe(true);
  expect(schema.safeParse({ ok: true, data: { ...data, appId: 'public' } }).success).toBe(true);
  for (const field of ['pin', 'credentials', 'replyTarget', 'appSecret', 'account', 'token'])
    expect(schema.safeParse({ ok: true, data: { ...data, [field]: 'secret' } }).success).toBe(
      false,
    );
  expect(schema.safeParse({ ok: false, code: 'error' }).success).toBe(false);
  expect(responses['channel.bind'].safeParse({ ok: true, data }).success).toBe(false);
});
