import { currentAdminAuth } from '../../../admin-session'

export async function POST(request: Request) {
  const auth = currentAdminAuth()
  if (!auth) return Response.json({ message: '请通过托盘打开管理后台' }, { status: 503 })
  const input = await request.json().catch(() => null)
  const token = typeof input?.token === 'string' && input.token.length < 200 ? input.token : ''
  const result = auth.redeem(request.headers, token)
  if (result.status !== 200) return Response.json({ message: '入口已失效，请从托盘重新打开' }, { status: result.status })
  return Response.json({ csrf: result.csrf }, { headers: { 'set-cookie': result.cookie, 'cache-control': 'no-store' } })
}
