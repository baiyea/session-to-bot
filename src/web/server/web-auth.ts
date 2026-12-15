import { createHmac, randomBytes } from 'node:crypto';
import { noncePattern, validProof } from '../../core/backend/ipc/client.ts';

export function sign(secret: string, scope: string, value: string) {
  return createHmac('sha256', secret)
    .update(scope + ':' + value)
    .digest('hex');
}

export const bootstrapLifetime = 90_000;
export const sessionLifetime = 8 * 60 * 60_000;

export function issueToken(secret: string, scope: string, now = Date.now()) {
  const value = now + '.' + randomBytes(32).toString('hex');
  return value + '.' + sign(secret, scope, value);
}

export function issueBootstrap(secret: string, now = Date.now()) {
  return issueToken(secret, 'bootstrap', now);
}

export function tokenExpires(secret: string, scope: string, token: string, lifetime: number) {
  const [created, nonce, signature, extra] = token.split('.', 4);
  if (
    extra !== undefined ||
    !created ||
    !/^\d{1,16}$/.test(created) ||
    !nonce ||
    !noncePattern.test(nonce)
  )
    return 0;
  const expires = Number(created) + lifetime;
  const now = Date.now();
  if (
    expires <= now ||
    Number(created) > now ||
    !validProof(sign(secret, scope, created + '.' + nonce), signature)
  )
    return 0;
  return expires;
}
