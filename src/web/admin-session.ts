import { bootstrapLifetime, issueToken, sessionLifetime, sign, tokenExpires } from '../infrastructure/web/web-auth.ts'
import { validProof } from '../infrastructure/ipc/control-protocol.ts'

export { issueBootstrap } from '../infrastructure/web/web-auth.ts'

export function createAdminAuth(secret: string, origin: string) {
  const used = new Map<string, number>()
  const expectedHost = new URL(origin).host
  const cookieName = 'stb_session_' + new URL(origin).port

  function sameOrigin(headers: Headers) {
    return headers.get('host') === expectedHost && headers.get('origin') === origin
  }

  return {
    authorize(headers: Headers) {
      if (!sameOrigin(headers)) return 403
      const session = headers.get('cookie')?.split(';').map(value => value.trim())
        .find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1)
      if (!session || !tokenExpires(secret, 'session', session, sessionLifetime)
        || !validProof(sign(secret, 'csrf', session), headers.get('x-session-to-bot-csrf'))) return 401
      return 200
    },
    redeem(headers: Headers, token: string) {
      if (!sameOrigin(headers)) return { status: 403 } as const
      const now = Date.now()
      for (const [value, expires] of used) if (expires <= now) used.delete(value)
      const expires = tokenExpires(secret, 'bootstrap', token, bootstrapLifetime)
      if (!expires || used.has(token)) return { status: 401 } as const
      used.set(token, expires)
      const session = issueToken(secret, 'session')
      return {
        status: 200,
        cookie: cookieName + '=' + session + '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' + sessionLifetime / 1000,
        csrf: sign(secret, 'csrf', session),
      } as const
    },
  }
}

let auth: ReturnType<typeof createAdminAuth> | undefined
export function currentAdminAuth() {
  const secret = process.env.SESSION_TO_BOT_WEB_SECRET
  const origin = process.env.SESSION_TO_BOT_WEB_ORIGIN
  if (!secret || !origin) return
  return auth ??= createAdminAuth(secret, origin)
}
