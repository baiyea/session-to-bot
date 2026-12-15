import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { fileURLToPath } from 'node:url';
import { createAdminAuth } from './admin-session.js';
import { ready } from './ready.js';
import { bootstrap } from './bootstrap.js';
import { control } from './control.js';
import { requestControl } from '../../core/backend/ipc/client.js';

export function createApp(origin: string, key: string, ipc = requestControl) {
  const app = new Hono();
  const auth = createAdminAuth(key, origin);
  const host = new URL(origin).host;
  app.use('*', async (c, next) => {
    c.header('X-Frame-Options', 'DENY');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'no-store');
    if (c.req.header('host') !== host) return c.body(null, 403);
    await next();
  });
  app.get('/api/ready', ready(key));
  app.post('/api/bootstrap', bootstrap(auth));
  app.post('/api/control', control(auth, ipc));
  app.all('/api/*', c => c.notFound());
  app.use('*', serveStatic({ root: fileURLToPath(new URL('../client/', import.meta.url)) }));
  return app;
}
if (import.meta.main) {
  const { SESSION_TO_BOT_WEB_ORIGIN: origin, SESSION_TO_BOT_WEB_SECRET: key } = process.env;
  if (!origin || !key || new URL(origin).hostname !== '127.0.0.1') throw Error('本机授权缺失');
  const app = createApp(origin, key);
  serve({ fetch: app.fetch, hostname: '127.0.0.1', port: Number(new URL(origin).port) });
}
