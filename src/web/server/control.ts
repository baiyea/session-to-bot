import type { Handler } from 'hono';
import type { createAdminAuth } from './admin-session.js';
import type { requestControl } from '../../core/backend/ipc/client.js';
import { controlRequest } from '../../core/commands.js';
const allowed = new Set([
  'start',
  'stop',
  'status',
  'channel.list',
  'agents.list',
  'agents.session.show',
  'agents.session.list',
  'channel.robot.list',
  'channel.robot.show',
  'channel.robot.update',
  'channel.robot.validate',
  'channel.robot.test',
  'channel.robot.remove',
  'channel.robot.add',
  'channel.binding.list',
  'channel.bind',
  'channel.unbind',
  'channel.message.list',
  'auth.status',
  'auth.cancel',
  'auth.pin',
]);
export const control =
  (auth: ReturnType<typeof createAdminAuth>, ipc: typeof requestControl): Handler =>
  async c => {
    const status = auth.authorize(c.req.raw.headers);
    if (status !== 200) return c.body(null, status);
    const r = controlRequest.safeParse(await c.req.json().catch(() => null)).data;
    if (!r || !allowed.has(r.command) || (r.command === 'channel.unbind' && !r.data.bindingId))
      return c.body(null, 400);
    return c.json(await ipc(r));
  };
