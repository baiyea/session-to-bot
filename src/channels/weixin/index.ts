import type { Channel } from '../../core/ports.js';
import { schema } from './schema.js';
import { auth } from './auth.js';
import { create } from './connection.js';
import { validate, request } from './http.js';
export function weixin(): Channel {
  return {
    description: {
      id: 'weixin',
      name: '微信',
      setup: 'qr',
      bindingHint: '仅扫码本人可通过微信文字单聊使用此会话，沿用原会话上下文和本机执行权限。',
      fields: [],
    },
    schema,
    auth: auth(),
    create,
    async test(robot) {
      const { token, baseUrl } = validate(robot.credentials);
      await request(AbortSignal.timeout(8000), 8000, sdk =>
        sdk.getUpdates({ token, baseUrl, timeoutMs: 3000, get_updates_buf: '' }),
      );
    },
  };
}
