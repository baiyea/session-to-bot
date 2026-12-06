import { createHash } from 'node:crypto';
import type { ChannelPort, ProvisioningProvider, Payload } from '../../core/ports.js';
import { createDingTalkChannel } from './channel.js';
import { NameLookupError } from './name.js';
function validate(fields: Payload) {
  const { appKey, appSecret } = fields;
  if (
    typeof appKey !== 'string' ||
    !appKey.trim() ||
    typeof appSecret !== 'string' ||
    !appSecret.trim()
  )
    throw new Error('无效凭据');
  return { appKey, appSecret };
}
export function dingTalkPort(
  provisioner?: ProvisioningProvider,
  lookup?: (key: string, signal: AbortSignal) => Promise<string | undefined>,
  channel = createDingTalkChannel,
): ChannelPort {
  const pendingName = '钉钉机器人（名称待确认）';
  return {
    id: 'dingtalk',
    name: '钉钉',
    pendingName,
    provisioner,
    validate,
    needsName: name => name === pendingName || /^钉钉扫码机器人 · [0-9a-f]{8}$/.test(name),
    publicId: v => validate(v).appKey,
    account: v => createHash('sha256').update(validate(v).appKey).digest('hex'),
    lookup: lookup && ((v, s) => lookup(validate(v).appKey, s)),
    publicError: e =>
      e instanceof NameLookupError ? e.message : '无法读取名称，请检查应用凭据和 DWS 登录状态。',
    connection: (robotId, v, onConnected) => channel({ robotId, ...validate(v) }, { onConnected }),
  };
}
