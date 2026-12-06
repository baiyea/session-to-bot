import { randomBytes } from 'node:crypto';
import { readFile } from '../../lib/fs.ts';
import { createConnection } from 'node:net';
import {
  controlPaths,
  errorResponse,
  frames,
  noncePattern,
  proof,
  validProof,
  type ControlPaths,
  type ControlRequest,
  type ControlResponse,
} from './control-protocol.ts';

export async function requestControl(
  request: ControlRequest,
  paths: ControlPaths = controlPaths(),
): Promise<ControlResponse> {
  let key: string;
  try {
    key = await readFile(paths.keyFile, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return errorResponse('unavailable', '桥接后台未启动');
    return errorResponse('unauthorized', '无法读取本机控制凭据');
  }
  if (!noncePattern.test(key)) return errorResponse('unauthorized', '本机控制凭据无效');
  const socket = createConnection(paths.socket);
  let socketError: NodeJS.ErrnoException | undefined;
  socket.on('error', error => {
    socketError = error;
  });
  socket.setTimeout(3_000, () => socket.destroy());
  const read = frames(socket);
  const nonce = randomBytes(32).toString('hex');
  try {
    socket.write(JSON.stringify({ nonce }) + '\n');
    const { challenge, proof: hello } = await read();
    if (
      typeof challenge !== 'string' ||
      !noncePattern.test(challenge) ||
      !validProof(proof(key, 'server', nonce), hello)
    ) {
      return errorResponse('unauthorized', '无法确认本机控制服务身份');
    }
    socket.setTimeout(90_000);
    socket.write(JSON.stringify({ proof: proof(key, 'client', challenge), request }) + '\n');
    const result = await read();
    if (
      result.ok === true ||
      (result.ok === false && typeof result.code === 'string' && typeof result.message === 'string')
    ) {
      return result as ControlResponse;
    }
    return errorResponse('control_failed', '本机控制服务响应无效');
  } catch {
    if (socketError && ['ENOENT', 'ECONNREFUSED', 'EPIPE'].includes(socketError.code ?? '')) {
      return errorResponse('unavailable', '桥接后台未启动');
    }
    return errorResponse('control_failed', '本机控制服务连接中断');
  } finally {
    socket.destroy();
  }
}
