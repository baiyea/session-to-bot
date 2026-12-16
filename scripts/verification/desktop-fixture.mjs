import { startDaemon } from '../../dist/core/backend/main.js';
import { requestControl } from '../../dist/core/backend/ipc/client.js';
import { fields, schema } from '../../dist/channels/dingtalk/schema.js';
import { z } from 'zod';
import { createInterface } from 'node:readline';

if (!process.env.SESSION_TO_BOT_HOME) throw Error('isolated home required');

function success(name, appKey) {
  return {
    state: 'success',
    robot: { name, account: appKey, credentials: { appKey, token: 'never-return' } },
  };
}

function channel(id, name) {
  const manual = id === 'dingtalk';
  const empty = z.strictObject({});
  const tickets = new Map();
  let expireFirst = id === 'feishu';
  return {
    description: {
      id,
      name,
      setup: 'qr',
      webAuth: id !== 'weixin',
      fields: manual ? fields : [],
    },
    schema: manual ? schema.or(empty) : empty,
    publicAppId: robot => robot.credentials.appKey,
    auth: {
      async start(input) {
        if (input.appKey) {
          if (input.appSecret === 'reject') throw Error('never-return');
          return success(input.name || '未命名机器人', input.appKey);
        }
        const ticket = {
          state: 'waiting',
          id: crypto.randomUUID(),
          url: 'https://example.invalid/fixture',
          expiresAt: Date.now() + 60000,
        };
        tickets.set(ticket.id, ticket);
        return ticket;
      },
      async cancel(ticket) {
        tickets.delete(ticket);
      },
      async status(ticket) {
        if (!tickets.has(ticket)) throw Error('cancelled');
        if (id === 'weixin') return { ...tickets.get(ticket), state: 'pin_required' };
        if (id !== 'feishu') return tickets.get(ticket);
        tickets.delete(ticket);
        if (expireFirst) {
          expireFirst = false;
          return { state: 'expired', message: '二维码已过期' };
        }
        return success('飞书助手', 'cli_0123456789abcdef');
      },
      async submitPin(ticket, pin) {
        if (!tickets.has(ticket) || pin !== '0234') throw Error('rejected');
        tickets.delete(ticket);
        return success('扫码助手', 'wx-fixture');
      },
    },
    async test() {},
    create(robot, receive) {
      let active = false;
      return {
        isConnected: () => active,
        async connect() {
          if (robot.account === 'error') throw Error('never-return');
          if (robot.account === 'reconnect') return;
          active = true;
          // 18 inbound messages and 36 confirmed fragments cross the 50-row page boundary.
          const count = robot.account === 'release' ? 18 : 1;
          for (let i = 1; i <= count; i++) {
            receive({
              messageId: 'm-' + i,
              chat: { robotId: robot.id, chatId: 'chat' },
              chatName: '项目群',
              senderId: 'reviewer',
              senderName: '测试员',
              replyTarget: { type: 'direct', id: 'chat' },
              text: '发布检查 ' + i,
            });
          }
        },
        async disconnect() {
          active = false;
        },
        async sendMessage(target, text) {
          if (target.id !== 'chat') throw Error();
          for (const part of text.split('|'))
            if (target.isCurrent()) target.onSent(part, Date.now());
        },
      };
    },
  };
}

function agent(id, name, entries) {
  const sessions = Object.entries(entries).map(([key, title]) => ({
    id: key,
    name: title,
    cwd: key === 'long' ? '/projects/' + 'SessionToBotEnterprise'.repeat(6) : '/projects/' + id,
    availability: key === 'busy' ? 'busy' : 'available',
    source: id === 'codex' ? 'desktop' : 'cli',
  }));
  return {
    id,
    name,
    async getSession(key) {
      const session = sessions.find(s => s.id === key);
      if (!session) throw Error('missing session');
      return session;
    },
    async listSessions() {
      return sessions;
    },
    async sendMessage(key, text) {
      return { success: true, text: '第一段 ' + text + '|第二段 ' + text };
    },
  };
}

const channels = [
  channel('dingtalk', '钉钉'),
  channel('feishu', '飞书'),
  channel('weixin', '微信'),
];
const agents = [
  agent('codex', 'Codex', {
    release: '版本发布检查',
    revision: '机器人绑定交互',
    long: '正式管理页回归测试'.repeat(8),
    busy: '占用中的任务',
    reconnect: '连接恢复',
    error: '异常告警',
  }),
  agent('claude', 'Claude Code', {
    release: '独立项目审阅',
    review: '代码检查',
    concurrent: '另一窗口操作',
  }),
];
const daemon = await startDaemon(
  undefined,
  new Map(channels.map(c => [c.description.id, c])),
  new Map(agents.map(a => [a.id, a])),
);
try {
  for (let i = 0; i < 2; i++) {
    const result = await requestControl({ command: 'web.open' });
    if (!result.ok) throw Error(result.code);
    console.log(result.data.url);
  }
  for await (const line of createInterface({ input: process.stdin })) {
    if (line === 'exit') break;
  }
} finally {
  await daemon.shutdown();
}
