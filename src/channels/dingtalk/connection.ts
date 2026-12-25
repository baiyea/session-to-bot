import type { Channel } from '../../core/ports.js';
import { dingTalkPort } from './adapter.js';

export const create: Channel['create'] = (robot, receive, state) => {
  let generation = 0,
    failed = false;
  const adapter = dingTalkPort().connection(
    robot.id,
    robot.credentials,
    () => {
      generation++;
    },
    () => {
      failed = true;
    },
  );
  return {
    executionReceipts: true,
    connect: () =>
      adapter.connect(async message => {
        receive(message);
      }),
    disconnect: () => adapter.disconnect(),
    generation: () => generation,
    failed: () => failed,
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
