import { describe, expect, it } from 'vitest';
import { createAdminAuth, issueBootstrap } from './admin-session';

const origin = 'http://127.0.0.1:30991';
const secret = 'isolated-credential-fixture';
const sameOrigin = new Headers({ origin, host: '127.0.0.1:30991' });

describe('local admin session', () => {
  it('bootstrap_is_single_use', () => {
    const auth = createAdminAuth(secret, origin);
    const token = issueBootstrap(secret);
    const first = auth.redeem(sameOrigin, token);
    expect(first.status).toBe(200);
    expect(auth.redeem(sameOrigin, token).status).toBe(401);
    if (first.status !== 200) throw new Error('No cookie');
    const browser = new Headers(sameOrigin);
    browser.set('cookie', first.cookie.split(';')[0]);
    expect(auth.authorize(browser)).toBe(401);
    browser.set('x-session-to-bot-csrf', first.csrf);
    expect(auth.authorize(browser)).toBe(200);
  });

  it('rejects_foreign_origin_or_host and rejects_unauthenticated_action', () => {
    const auth = createAdminAuth(secret, origin);
    const token = issueBootstrap(secret);
    const foreign = new Headers(sameOrigin);
    foreign.set('origin', 'https://outside.example');
    expect(auth.redeem(foreign, token).status).toBe(403);
    const rebind = new Headers(sameOrigin);
    rebind.set('host', 'other.example');
    expect(auth.authorize(rebind)).toBe(403);
    expect(auth.authorize(sameOrigin)).toBe(401);
    const expired = issueBootstrap(secret, Date.now() - 100_000);
    expect(auth.redeem(sameOrigin, expired).status).toBe(401);
  });
});
