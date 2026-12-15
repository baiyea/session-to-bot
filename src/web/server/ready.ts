import type { Handler } from 'hono';
import { sign } from './web-auth.js';
import { noncePattern } from '../../core/backend/ipc/client.js';
export const ready =
  (key: string): Handler =>
  c => {
    const challenge = c.req.header('x-session-to-bot-ready');
    if (!challenge || !noncePattern.test(challenge)) return c.body(null, 403);
    c.header('x-session-to-bot-proof', sign(key, 'ready', challenge));
    return c.body(null, 204);
  };
