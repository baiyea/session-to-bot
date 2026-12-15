import type { Channel } from '../../core/ports.js';
import { schema, fields } from './schema.js';
import { auth, verify } from './auth.js';
import { create } from './connection.js';

export function dingtalk(): Channel {
  return {
    description: { id: 'dingtalk', name: '钉钉', setup: 'manual', fields: fields },
    schema,
    auth: auth,
    create,
    async test(robot) {
      await verify(robot.credentials);
    },
  };
}
