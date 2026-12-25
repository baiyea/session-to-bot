import type { Channel } from '../../core/ports.js';
import { schema } from './schema.js';
import { auth } from './auth.js';
import { create } from './connection.js';
import { feishuPort } from './adapter.js';
export function feishu(): Channel {
  return {
    description: {
      id: 'feishu',
      name: '飞书',
      setup: 'qr',
      webAuth: true,
      setupHint: '请启用机器人并通过长连接订阅 im.message.receive_v1，按组织要求发布。',
      editDisabledReason: '飞书仅支持新建应用，暂不支持重新授权。',
      bindingHint: '能使用机器人的成员共享原会话上下文和本机执行权限。群聊回复对群成员可见。',
      fields: [],
    },
    publicAppId: robot => feishuPort().publicId(robot.credentials),
    schema,
    auth: auth(),
    create,
    async test(robot) {
      await feishuPort().lookup!(robot.credentials, AbortSignal.timeout(10000));
    },
  };
}
