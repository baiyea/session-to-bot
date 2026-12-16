import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { appendFile, mkdir, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { rowSchema } from '../../commands.js';
import type { HistoryRow, Cursor } from '../../models.js';
const key = (id: string) => createHash('sha256').update(id).digest('hex');
const compare = (a: Cursor, b: Cursor) =>
  b.time - a.time || b.file.localeCompare(a.file) || b.offset - a.offset;
async function names(dir: string) {
  try {
    return await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}
export function messages(root: string) {
  const base = join(root, 'channels');
  const writes = new Map<string, Promise<void>>();
  async function appendMessage(row: HistoryRow) {
    const { channelId, robotId, chatId } = rowSchema.parse(row);
    if (!/^[a-z][a-z0-9_-]*$/.test(channelId)) throw Error('invalid channel');
    const dir = join(base, channelId, key(robotId)),
      file = join(dir, key(chatId) + '.jsonl');
    const line = JSON.stringify(row) + '\n';
    const job = (writes.get(file) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await appendFile(file, line, { mode: 0o600 });
      });
    writes.set(file, job);
    try {
      await job;
    } finally {
      if (writes.get(file) === job) writes.delete(file);
    }
  }
  async function listMessages({
    robotId,
    bindingId,
    before,
    limit = 50,
  }: {
    robotId: string;
    bindingId?: string;
    before?: Cursor;
    limit?: number;
  }) {
    const page: { row: HistoryRow; cursor: Cursor }[] = [];
    for (const channel of await names(base)) {
      const dir = join(base, channel, key(robotId));
      for (const name of await names(dir)) {
        if (!/^[a-f0-9]{64}\.jsonl$/.test(name)) continue;
        let offset = 0;
        for await (const line of createInterface({
          input: createReadStream(join(dir, name)),
          crlfDelay: Infinity,
        })) {
          const start = offset;
          offset += Buffer.byteLength(line) + 1;
          let row: HistoryRow;
          try {
            row = rowSchema.parse(JSON.parse(line));
          } catch {
            continue;
          }
          if (row.robotId !== robotId || row.channelId !== channel) continue;
          if (bindingId !== undefined && row.bindingId !== bindingId) continue;
          const cursor = { time: row.time, file: name.slice(0, 64), offset: start };
          if (before && compare(cursor, before) <= 0) continue;
          page.push({ row, cursor });
          if (page.length > limit * 2) {
            page.sort((a, b) => compare(a.cursor, b.cursor));
            page.length = limit + 1;
          }
        }
      }
    }
    page.sort((a, b) => compare(a.cursor, b.cursor));
    return {
      items: page.slice(0, limit).map(item => item.row),
      nextCursor: page.length > limit ? page[limit - 1].cursor : undefined,
    };
  }
  return { appendMessage, listMessages };
}
