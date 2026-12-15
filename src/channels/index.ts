import type { Channel } from '../core/ports.js';
import { dingtalk } from './dingtalk/index.js';
import { feishu } from './feishu/index.js';
import { weixin } from './weixin/index.js';
export function channels(
  items: Channel[] = [
    dingtalk(),
    feishu(),
    ...(process.env.SESSION_TO_BOT_WEIXIN === '1' ? [weixin()] : []),
  ],
) {
  const registry = new Map<string, Channel>();
  for (const item of items) {
    const { id } = item.description;
    if (!/^[a-z][a-z0-9_-]*$/.test(id) || registry.has(id))
      throw Error('invalid channel registration');
    registry.set(id, item);
  }
  return registry;
}
