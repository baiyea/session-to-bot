import type { Channel } from '../../core/ports.js';
import { weixinPort } from './adapter.js';
import { fragments } from './fragments.js';
export const create: Channel['create'] = (robot, receive, state) => {
  const adapter = weixinPort({
    read: () => String(state.read() ?? ''),
    write: (_, cursor) => state.save(cursor),
  }).connection(robot.id, robot.credentials);
  return {
    connect: () =>
      adapter.connect(async message => {
        receive(message);
      }),
    disconnect: () => adapter.disconnect(),
    isConnected: () => adapter.connected,
    async sendMessage(target, text) {
      const current = () =>
        target.isCurrent() &&
        typeof target.receivedAt === 'number' &&
        Date.now() - target.receivedAt < 86400000;
      for (const part of fragments(text)) {
        if (
          !current() ||
          (await adapter.sendText(target, part, current, (_, sent, time) =>
            target.onSent(sent, time),
          )) === false
        )
          throw Error('未提交');
      }
    },
  };
};
