import { requestControl } from '../../../../core/control-client.ts'
import { parseControlRequest } from '../../../../core/control-protocol.ts'
import { currentAdminAuth } from '../../../admin-session'

export async function POST(request: Request) {
  const auth = currentAdminAuth()
  const status = auth?.authorize(request.headers) ?? 503
  if (status !== 200) {
    return Response.json({ ok: false, message: '请从托盘打开管理后台' }, { status })
  }
  const command = parseControlRequest(await request.json().catch(() => null))
  if (!command || command.command === 'shutdown' || command.command === 'openWeb') {
    return Response.json({ ok: false, message: '管理命令无效' }, { status: 400 })
  }
  return Response.json(await requestControl(command), { headers: { 'cache-control': 'no-store' } })
}
