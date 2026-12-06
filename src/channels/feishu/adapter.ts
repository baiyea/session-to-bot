import { createHash } from 'node:crypto';
import type { ChannelPort, Payload, ProvisioningProvider } from '../../core/ports.js';
import type { WSClient } from './sdk.js';
import { parseText } from './event.js';
import { feishuHttp } from './http.js';

const silent = () => {};
const logger = { error: silent, warn: silent, info: silent, debug: silent, trace: silent };

function validate({ appKey, appSecret }: Payload) {
  if (
    typeof appKey !== 'string' ||
    !/^cli_[0-9a-fA-F]{16}$/.test(appKey) ||
    typeof appSecret !== 'string' ||
    !appSecret.trim()
  )
    throw new Error('无效的飞书凭据');
  return { appKey, appSecret };
}

const connection: ChannelPort['connection'] = (robotId, secret, onConnected, onFailed) => {
  const config = { robotId, ...validate(secret) };
  const http = feishuHttp(config);
  let stop: AbortController | undefined;
  let connected = false;
  let starting: Promise<void> | undefined;
  return {
    get connected() {
      return connected;
    },
    connect(onMessage) {
      if (starting) return starting;
      const controller = (stop = new AbortController());
      const { signal } = controller;
      starting = new Promise<void>((resolve, reject) => {
        let socket: WSClient | undefined;
        const fail = () => {
          if (signal.aborted) return;
          controller.abort();
          onFailed?.();
        };
        const timeout = setTimeout(fail, 20_000);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timeout);
            connected = false;
            stop = undefined;
            starting = undefined;
            socket?.close({ force: true });
            reject(new Error('飞书连接失败，请核对应用凭据、长连接设置与网络'));
          },
          { once: true },
        );
        function ready() {
          if (signal.aborted) return;
          clearTimeout(timeout);
          connected = true;
          resolve();
          onConnected?.();
        }
        async function open() {
          const [{ WSClient, EventDispatcher }, bot] = await Promise.all([
            import('./sdk.js'),
            http.info(signal),
          ]);
          if (signal.aborted) return;
          const eventDispatcher = new EventDispatcher({ logger }).register({
            'im.message.receive_v1': async event => {
              signal.throwIfAborted();
              const message = parseText(config, bot.id, event);
              // The SDK sends a failure acknowledgement if local acceptance rejects.
              if (message) await onMessage(message);
            },
          });
          socket = new WSClient({
            appId: config.appKey,
            appSecret: config.appSecret,
            logger,
            httpInstance: http.discovery(signal),
            handshakeTimeoutMs: 10_000,
            wsConfig: { pingTimeout: 30 },
            onReady: ready,
            onReconnected: ready,
            onReconnecting: () => {
              if (!signal.aborted) connected = false;
            },
            onError: fail,
          });
          // start returns before the handshake. Only onReady resolves connect.
          await socket.start({ eventDispatcher });
        }
        void open().catch(fail);
      });
      return starting;
    },
    async disconnect() {
      stop?.abort();
    },
    sendText: http.sendText,
  };
};

export function feishuPort(provisioner?: ProvisioningProvider): ChannelPort {
  const pendingName = '飞书机器人（名称待确认）';
  return {
    id: 'feishu',
    name: '飞书',
    pendingName,
    provisioner,
    validate,
    needsName: name => name === pendingName,
    account: v => createHash('sha256').update(validate(v).appKey).digest('hex'),
    publicId: v => validate(v).appKey,
    lookup: async (v, s) => (await feishuHttp(validate(v)).info(s)).name,
    publicError: () => '无法读取飞书机器人名称，请核对应用凭据、机器人能力和发布状态。',
    connection,
  };
}
