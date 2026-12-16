import { it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { messages } from './messages.js';
it('retains duplicate IDs across chats and binding generations indefinitely', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stb-')),
    robotId = '../' + 'r'.repeat(500);
  const row = {
    type: 'in' as const,
    channelId: 'fake',
    robotId,
    chatId: '../../a',
    bindingId: 'old',
    messageId: 'same',
    time: 1,
    text: '长',
  };
  const store = messages(root);
  expect((await store.listMessages({ robotId })).items).toEqual([]);
  await Promise.all([row, row, { ...row, chatId: 'c', bindingId: 'new' }].map(store.appendMessage));
  const db = messages(root);
  const page = await db.listMessages({ robotId, limit: 2 });
  const last = await db.listMessages({ robotId, limit: 2, before: page.nextCursor });
  expect(last.items).toHaveLength(1);
  expect([...page.items, ...last.items].map(r => r.bindingId).sort()).toEqual([
    'new',
    'old',
    'old',
  ]);
  await expect(store.appendMessage({ ...row, channelId: '../' })).rejects.toThrow();
});

it('filters by binding before paging while retaining the full robot history', async () => {
  const store = messages(mkdtempSync(join(tmpdir(), 'stb-')));
  const robotId = 'r';
  for (let time = 1; time <= 12; time++)
    await store.appendMessage({
      robotId,
      channelId: 'fake',
      chatId: time % 2 ? 'direct' : 'group',
      type: time % 2 ? 'in' : 'out',
      bindingId: time % 3 ? 'old' : 'new',
      time,
      text: String(time),
    });
  const filter = { robotId, bindingId: 'new', limit: 2 };
  const first = await store.listMessages(filter);
  expect(first.items.map(r => r.time)).toEqual([12, 9]);
  const last = await store.listMessages({ ...filter, before: first.nextCursor });
  expect(last.items.map(r => r.time)).toEqual([6, 3]);
  expect(last.nextCursor).toBeUndefined();
  expect((await store.listMessages({ robotId, bindingId: 'missing' })).items).toEqual([]);
  expect((await store.listMessages({ robotId })).items).toHaveLength(12);
});
