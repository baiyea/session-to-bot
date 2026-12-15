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
