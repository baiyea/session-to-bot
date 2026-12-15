import { it, vi, expect } from 'vitest';
import { bridge } from './bridge.js';
function fixture() {
  const pending = Promise.withResolvers();
  const sendMessage = vi.fn(() => pending.promise);
  const reply = vi.fn(async (target, text) => {
    if (target.isCurrent()) target.onSent(text, 1);
  });
  const append = vi.fn(async () => {});
  let bindingId = 'B1';
  const source = {
    channelId: 'fake',
    binding: { id: 'B1', agent: 'a', sessionId: 'S1', robotId: 'R1' },
    connection: { isConnected: () => true, sendMessage: reply },
    current: () => bindingId === 'B1',
  };
  const event = {
    chat: { robotId: 'R1', chatId: 'C1' },
    text: 'in',
    messageId: 'm',
    replyTarget: { type: 'direct', id: 'C1', token: 'private' },
  };
  const receive = () => bridge(new Map([['a', { sendMessage }]]), append, () => {})(source, event);
  return {
    receive,
    change: () => {
      bindingId = 'B2';
    },
    pending,
    sendMessage,
    reply,
    append,
  };
}
it('drops a late result on rebinding even the same session', async () => {
  const f = fixture();
  const job = f.receive();
  await vi.waitFor(() => expect(f.sendMessage).toHaveBeenCalledOnce());
  f.change();
  f.pending.resolve({ success: true, text: 'old' });
  await job;
  expect(f.reply).not.toHaveBeenCalled();
});
it('checks again after intake and before submitting', async () => {
  const f = fixture();
  f.append.mockImplementation(async () => f.change());
  await f.receive();
  expect(f.sendMessage).not.toHaveBeenCalled();
});
it('accepts duplicates concurrently even without storage', async () => {
  const f = fixture();
  f.append.mockRejectedValue(Error('disk'));
  const jobs = [f.receive(), f.receive()];
  await vi.waitFor(() => expect(f.sendMessage).toHaveBeenCalledTimes(2));
  f.pending.resolve({ success: false, code: 'busy', message: 'safe' });
  await Promise.all(jobs);
  expect(f.reply).toHaveBeenCalledTimes(2);
  expect(f.reply.mock.calls[0][1]).toBe('safe');
});
it('never replays unknown parts on next intake and excludes reply tokens', async () => {
  const f = fixture();
  f.reply.mockImplementationOnce(async target => {
    target.onSent('first', 1);
    throw Error('unknown');
  });
  f.pending.resolve({ success: true, text: 'whole' });
  await f.receive();
  await f.receive();
  expect(f.reply).toHaveBeenCalledTimes(2);
  expect(f.append.mock.calls.map(([row]) => row.text)).toEqual(['in', 'first', 'in', 'whole']);
  expect(JSON.stringify(f.append.mock.calls)).not.toContain('private');
});
