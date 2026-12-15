import type { Handler } from 'hono';
import type { createAdminAuth } from './admin-session.js';
export const bootstrap =
  (auth: ReturnType<typeof createAdminAuth>): Handler =>
  async c => {
    const body = await c.req.json<{ token?: unknown }>().catch(() => null);
    if (typeof body?.token !== 'string') return c.body(null, 400);
    const result = auth.redeem(c.req.raw.headers, body.token);
    if (result.status !== 200) return c.body(null, result.status);
    c.header('Set-Cookie', result.cookie);
    return c.json({ csrf: result.csrf });
  };
