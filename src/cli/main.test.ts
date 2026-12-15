import { expect, it, vi } from 'vitest';
import { createProgram } from './main.js';
import manifest from '../../package.json';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('implements the complete command tree and local validation', async () => {
  const request = vi.fn();
  const cli = createProgram({ request });
  expect(cli.version()).toBe(manifest.version);
  const leaves = (cmd, prefix = '') =>
    cmd.commands.flatMap(c =>
      c.commands.length ? leaves(c, prefix + c.name() + '.') : [prefix + c.name()],
    );
  expect(leaves(cli).sort()).toEqual(
    'start stop status daemon.shutdown web.open channel.list channel.robot.list channel.robot.add channel.robot.show channel.robot.update channel.robot.remove channel.robot.test channel.bind channel.unbind channel.binding.list channel.message.list agents.list agents.session.list agents.session.show'
      .split(' ')
      .sort(),
  );
  await expect(
    cli.parseAsync(['channel', 'bind', '--agent', 'a', '--session', 's'], { from: 'user' }),
  ).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it('submits identical fields from terminal and config without echo', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'cli-')), 'input.json');
  writeFileSync(path, JSON.stringify({ secret: 'hidden' }));
  const ask = vi.fn(async () => 'hidden'),
    write = vi.fn();
  const request = vi.fn(async r => ({
    ok: true,
    data:
      r.command === 'channel.list'
        ? [
            {
              id: 'custom',
              setup: 'manual',
              fields: [{ key: 'secret', label: 'Secret', sensitive: true, required: true }],
            },
          ]
        : { state: 'success', robot: { id: 'r' } },
  }));
  for (const args of [[], ['--config', path]])
    await createProgram({ ask, write, request }).parseAsync(
      ['channel', 'robot', 'add', '--platform', 'custom', ...args],
      { from: 'user' },
    );
  expect(ask).toHaveBeenCalledWith('Secret', true, expect.anything());
  expect(
    request.mock.calls.filter(([r]) => r.command === 'channel.robot.add').map(([r]) => r.data),
  ).toEqual(Array(2).fill({ platform: 'custom', input: { secret: 'hidden' } }));
  expect(JSON.stringify(write.mock.calls)).not.toContain('hidden');
});
it('renders QR and submits PIN privately', async () => {
  const write = vi.fn();
  const request = vi.fn(async r => ({
    ok: true,
    data:
      r.command === 'channel.list'
        ? [{ id: 'custom', setup: 'qr', fields: [] }]
        : r.command === 'auth.pin'
          ? { state: 'success', robot: { id: 'r' } }
          : { id: 'id', state: 'pin_required', url: 'https://example.com' },
  }));
  await createProgram({ request, write, ask: async () => '0123' }).parseAsync(
    ['channel', 'robot', 'add', '--platform', 'custom'],
    { from: 'user' },
  );
  expect(request).toHaveBeenCalledWith({ command: 'auth.pin', data: { id: 'id', pin: '0123' } });
  expect(JSON.stringify(write.mock.calls)).not.toContain('0123');
  expect(write.mock.calls.length).toBeGreaterThan(1);
});
it('cancels a pending authorization on terminal interruption', async () => {
  const request = vi.fn(async r => ({
    ok: true,
    data:
      r.command === 'channel.list'
        ? [{ id: 'custom', fields: [] }]
        : { id: 'id', state: 'pin_required', url: 'https://example.com' },
  }));
  await expect(
    createProgram({
      request,
      write: vi.fn(),
      ask: async () => {
        throw Error('abort');
      },
    }).parseAsync(['channel', 'robot', 'add', '--platform', 'custom'], { from: 'user' }),
  ).rejects.toThrow('abort');
  expect(request).toHaveBeenLastCalledWith({ command: 'auth.cancel', data: { id: 'id' } });
});
