import { requestControl } from '../../../../infrastructure/ipc/control-client.ts';
import {
  parseControlRequest,
  type ControlRequest,
} from '../../../../infrastructure/ipc/control-protocol.ts';
import { currentAdminAuth } from '../../../admin-session';

const webCommands = new Set<ControlRequest['command']>([
  'status',
  'capabilities',
  'start',
  'stop',
  'listBindings',
  'testRobot',
  'saveRobot',
  'getRobotAppId',
  'retryRobotName',
  'bind',
  'unbind',
  'listWorkspaceSessions',
  'getSessionWorkspace',
  'listRobotMessages',
  'startProvisioning',
  'submitProvisioningPin',
  'provisioningStatus',
  'cancelProvisioning',
  'retryProvisioning',
  'discardProvisioning',
]);

export async function POST(request: Request) {
  const auth = currentAdminAuth();
  const status = auth?.authorize(request.headers) ?? 503;
  if (status !== 200) {
    return Response.json({ ok: false, message: '请从托盘打开管理后台' }, { status });
  }
  const command = parseControlRequest(await request.json().catch(() => null));
  if (
    !command ||
    !webCommands.has(command.command) ||
    (command.command === 'unbind' && !command.bindingId)
  ) {
    return Response.json({ ok: false, message: '管理命令无效' }, { status: 400 });
  }
  return Response.json(await requestControl(command), { headers: { 'cache-control': 'no-store' } });
}
