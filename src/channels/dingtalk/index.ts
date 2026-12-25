import type { Channel } from '../../core/ports.js';
import { schema, fields } from './schema.js';
import { auth, verify } from './auth.js';
import { create } from './connection.js';
import { dingTalkPort } from './adapter.js';

export function dingtalk(): Channel {
  return {
    description: {
      id: 'dingtalk',
      name: '钉钉',
      setup: 'manual',
      bindingHint: '能使用机器人的成员共享原会话上下文和本机执行权限。群聊回复对群成员可见。',
      fields,
    },
    publicAppId: robot => dingTalkPort().publicId(robot.credentials),
    schema,
    auth: auth,
    create,
    async test(robot) {
      await verify(robot.credentials);
    },
  };
}
