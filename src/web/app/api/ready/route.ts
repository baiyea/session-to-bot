import { sign } from '../../../../infrastructure/web/web-auth.ts'
import { noncePattern } from '../../../../infrastructure/ipc/control-protocol.ts'

export const dynamic = 'force-dynamic'

export function GET(request: Request) {
  const secret = process.env.SESSION_TO_BOT_WEB_SECRET
  const origin = process.env.SESSION_TO_BOT_WEB_ORIGIN
  const challenge = request.headers.get('x-session-to-bot-ready')
  if (!secret || !origin || request.headers.get('host') !== new URL(origin).host
    || !challenge || !noncePattern.test(challenge)) return new Response(null, { status: 404 })
  return new Response(null, {
    status: 204, headers: { 'x-session-to-bot-proof': sign(secret, 'ready', challenge), 'cache-control': 'no-store' },
  })
}
