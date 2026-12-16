import dingtalk from './dingtalk.png';
import feishu from './feishu.png';
import claude from './claude.png';
import codex from './codex.png';

export const logos = { dingtalk, feishu, claude, codex };
export const channels = { dingtalk: '钉钉', feishu: '飞书' };
export const bindPreview = location.search === '?bind';
const demoPath = 'D:\\Code\\session-to-bot';
export const snapshot = bindPreview
  ? {
      labels: { [demoPath]: 'session-to-bot' },
      sessions: [
        {
          title: 'Windows会话测试',
          cwd: demoPath,
          sessionId: '00000000-0000-4000-8000-000000000001',
          source: 'desktop',
          availability: 'available',
          readiness: 'ready',
        },
      ],
      robots: [{ name: '钉钉机器人（名称待确认）', appId: 'demo-app-001' }],
    }
  : ['?demo', '?history-error'].includes(location.search)
    ? null
    : globalThis.workspaceSnapshot;
const sampleProjects = ['session-to-bot', 'report-studio', 'gateway'];
export const sessions =
  snapshot?.sessions ??
  [
    '版本发布检查',
    '桌面共享队列排查',
    '机器人绑定交互',
    'Windows 安装包验收',
    '月报模板校对',
    '工作区权限检查',
    '消息回执整理',
    '服务部署记录',
  ].map((title, i) => ({
    title,
    sessionId: 'demo-session-00' + (i + 1),
    source: 'desktop',
    availability: i === 7 ? 'busy' : 'available',
    readiness: 'ready',
    cwd: '~/Projects/' + sampleProjects[i < 4 ? 0 : i < 6 ? 1 : 2],
  }));
export const titleOf = s => s.title.trim() || s.sessionId;
export const labels =
  snapshot?.labels ?? Object.fromEntries(sampleProjects.map(x => ['~/Projects/' + x, x]));
export const demoKey = i => 'demo-app-' + String(i + 1).padStart(3, '0');
const demoHistory = [
  [
    '10:18',
    '这次发布还需要检查什么？',
    '先核对 macOS 和 Windows 安装包的校验值，再分别检查托盘启动、会话绑定和消息回传。',
  ],
  [
    '10:21',
    'macOS 上怎么验证消息回传？',
    '从菜单栏打开管理后台，确认「发布助手」绑定到「版本发布检查」。然后在钉钉研发群里发一条测试消息，核对这里的回复与群里收到的内容。',
  ],
].flatMap(([time, text, answer]) => [
  { incoming: true, meta: '林夏发自研发群', time, text },
  { who: 'Codex', meta: '经发布助手回复研发群', time, text: answer },
]);
export const initialRobots = (
  snapshot?.robots ??
  ['发布助手', '研发值班', '报告助手', '测试机器人'].map((name, i) => ({
    name,
    channelId: i === 2 ? 'feishu' : 'dingtalk',
    appId: demoKey(i),
    sessionId: sessions[[0, 1, 4, -1][i]]?.sessionId,
    status: i === 1 ? 'disconnected' : 'connected',
    messages: i === 0 ? demoHistory : [],
  }))
).map((x, i) => ({
  id: x.id || 'demo-robot-' + (i + 1),
  name: x.dingTalkName || x.name,
  channel: x.channelId || 'dingtalk',
  appId: x.appId,
  status: x.status || 'connected',
  sessionId: x.sessionId,
  messages: (x.messages || [])
    .filter(m => !snapshot || Date.now() - m.when < 90 * 86400000)
    .map(m => {
      const via = '经' + x.name + '回复';
      return !m.incoming && m.meta.startsWith(via) ? { ...m, chat: m.meta.slice(via.length) } : m;
    }),
}));

export const permission = channel =>
  (channel === 'feishu'
    ? '应用可用范围由飞书管理。单聊和群内 @ 机器人共享同一会话上下文和本机权限。群回复对群成员可见。'
    : (channel ? '钉钉' : '机器人平台') + '可用范围内的成员将共享原会话。') +
  '任务按 Desktop 当前权限执行，包括完全访问。';
export const feishuSetup =
  '请在飞书开放平台确认已启用机器人、通过长连接订阅接收消息，并按需完成发布或管理员审批。绑定后请在飞书验证实际收发。';
export const readiness = {
  ready: '就绪',
  busy: '会话忙碌',
  not_loaded: '请在桌面打开会话',
  unsupported: '当前平台或版本暂不支持',
};
export const delivery = {
  pending: '排队中',
  running: '处理中',
  completed: '已回复',
  approval_required: '需要本机审批',
  session_in_use: '会话写入被占用',
  session_unavailable: '会话不可用',
  interrupted: '已中断',
  failed: '处理失败',
  uncertain: '执行结果不确定',
  binding_changed: '绑定已变更',
  reply_failed: '回复失败',
  expired: '已过期',
};
