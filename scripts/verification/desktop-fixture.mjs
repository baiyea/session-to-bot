import { startDaemon } from '../../dist/core/backend/main.js';
import { requestControl } from '../../dist/core/backend/ipc/client.js';
import { codex } from '../../dist/agents/codex/index.js';
import { dingtalk } from '../../dist/channels/dingtalk/index.js';
import { fields, schema } from '../../dist/channels/dingtalk/schema.js';
import { feishu } from '../../dist/channels/feishu/index.js';
import { weixin } from '../../dist/channels/weixin/index.js';
import { z } from 'zod';
import { createInterface } from 'node:readline';

if (!process.env.SESSION_TO_BOT_HOME) throw Error('isolated home required');

function success(name, appKey) {
  return {
    state: 'success',
    robot: { name, account: appKey, credentials: { appKey, appSecret: 'never-return' } },
  };
}

function channel({ description, publicAppId }) {
  const { id } = description;
  const manual = id === 'dingtalk';
  const empty = z.strictObject({});
  const tickets = new Map();
  let expireFirst = id === 'feishu';
  const attempts = new Map();
  return {
    description: {
      ...description,
      // Keep a combined QR and manual channel to exercise both form paths.
      ...(manual && { setup: 'qr', webAuth: true, fields }),
    },
    schema: manual ? schema.or(empty) : empty,
    publicAppId,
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
          const count = (attempts.get(robot.id) ?? 0) + 1;
          attempts.set(robot.id, count);
          if (robot.account === 'error' && count === 1) throw Error('never-return');
          // A second connection would become healthy, so the browser can detect a spurious retry.
          if (robot.account === 'reconnect' && count === 1) return;
          active = true;
          // 18 inbound messages and 36 confirmed fragments cross the 50-row page boundary.
          const messages = robot.account === 'release' ? 18 : 1;
          for (let i = 1; i <= messages; i++) {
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

function agent(id, name, entries, executionHint) {
  const sessions = Object.entries(entries).map(([key, title]) => ({
    id: key,
    name: title,
    cwd: key === 'long' ? '/projects/' + 'SessionToBotEnterprise'.repeat(6) : '/projects/' + id,
    availability:
      key === 'revision' || key === 'long'
        ? undefined
        : key === 'busy' || key === 'unavailable'
          ? key
          : 'available',
    source: id === 'codex' ? 'desktop' : 'cli',
  }));
  return {
    id,
    name,
    executionHint,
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

const channels = [dingtalk(), feishu(), weixin()].map(channel);
const agents = [
  agent(
    'codex',
    'Codex',
    {
      release: '版本发布检查',
      revision: '机器人绑定交互',
      long: '正式管理页回归测试'.repeat(8),
      busy: '占用中的任务',
      unavailable: '暂不可用的任务',
      reconnect: '连接恢复',
      error: '异常告警',
    },
    codex(process.env.SESSION_TO_BOT_HOME).executionHint,
  ),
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
