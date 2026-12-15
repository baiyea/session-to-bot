import type { Channel } from '../../core/ports.js';
import { schema } from './schema.js';
import { auth } from './auth.js';
import { create } from './connection.js';
import { feishuPort } from './adapter.js';
export function feishu(): Channel {
  return {
    description: { id: 'feishu', name: '飞书', setup: 'qr', fields: [] },
    schema,
    auth: auth(),
    create,
    async test(robot) {
      await feishuPort().lookup!(robot.credentials, AbortSignal.timeout(10000));
    },
  };
}
