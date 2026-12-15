import type { Channel } from '../../core/ports.js';
import { feishuPort } from './adapter.js';

export const create: Channel['create'] = (robot, receive, state) => {
  const adapter = feishuPort().connection(robot.id, robot.credentials);
  return {
    connect: () =>
      adapter.connect(async message => {
        receive(message);
      }),
    disconnect: () => adapter.disconnect(),
    isConnected: () => adapter.connected,
    async sendMessage(target, text) {
      const current = () => target.isCurrent();
      for (const part of [text]) {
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
