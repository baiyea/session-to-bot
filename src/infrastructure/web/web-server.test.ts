import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { isOwnedAdmin } from './web-server.js';

describe('management process readiness', () => {
  it('opens_only_verified_server_when_port_is_taken', async () => {
    const server = createServer((request, response) => {
      const nonce = request.headers['x-session-to-bot-ready'];
      if (request.url === '/api/ready' && typeof nonce === 'string') {
        const proof = createHmac('sha256', 'key')
          .update('ready:' + nonce)
          .digest('hex');
        response.writeHead(204, { 'x-session-to-bot-proof': proof }).end();
      } else {
        response.writeHead(204).end();
      }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No loopback port');
    const origin = 'http://127.0.0.1:' + address.port;
    try {
      expect(await isOwnedAdmin(origin, 'wrong')).toBe(false);
      expect(await isOwnedAdmin(origin, 'key')).toBe(true);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
