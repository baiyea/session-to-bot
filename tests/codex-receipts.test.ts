import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { codex } from '../src/agents/codex/index.js';
import { createDesktopQueue } from '../src/agents/codex/desktop-queue.js';
import type { Rpc } from '../src/agents/codex/app-server.js';
import { bridge } from '../src/core/backend/bridge.js';
import type { HistoryRow, InboundMessage, SendTarget } from '../src/core/models.js';

vi.mock('node:timers/promises', async importOriginal => {
  const timers = await importOriginal<typeof import('node:timers/promises')>();
  return {
    ...timers,
    setTimeout(ms: number, value: unknown, { signal }: { signal: AbortSignal }) {
      return new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', abort);
          resolve(value);
        }, ms);
        function abort() {
          clearTimeout(timer);
          reject(signal.reason);
        }
        signal.addEventListener('abort', abort, { once: true });
      });
    },
  };
});

const intake = '桥接器已收到消息，正在转交 Codex。';
const waiting = 'Codex 已接收消息，暂未检测到执行进展，正在继续监测。';
const interrupted = 'Codex 本次执行已中断。请在 Codex Desktop 查看原会话。';
const networkFailure = 'Codex 执行失败，无法连接服务。请在 Codex Desktop 查看原会话。';
const genericFailure = 'Codex 处理失败，请在电脑上查看原会话。';
const project = '/fixture';
const session = 'fixture-session';
const clock = () => performance.now();
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const commentary = (text: string) => ({ type: 'agentMessage', phase: 'commentary', text });
const answer = (text: string) => ({ type: 'agentMessage', phase: 'final_answer', text });
const retry = { codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } } };
const exhausted = {
  codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } },
  message: 'PRIVATE',
};

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'stb-receipt-'));
  vi.stubEnv('SESSION_TO_BOT_HOME', home);
  mkdirSync(join(home, 'sessions'));
  writeFileSync(
    join(home, 'sessions', 'rollout-fixture.jsonl'),
    JSON.stringify({
      type: 'session_meta',
      payload: { id: session, cwd: project },
    }) + '\n',
  );
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    if (ms === 30 * 60_000) setTimeout(() => controller.abort(), ms).unref();
    return controller.signal;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

type Item = { type: string; clientId?: string; phase?: string; text?: string };
type State = {
  status: string;
  completedAt?: number | null;
  items?: Item[];
  error?: unknown;
};
type Submission = { id: string; input: string; time: number; startedAt: number };
function fixture(
  state: (elapsed: number, input: string) => State | 'read_failed',
  options: {
    offline?: boolean;
    receipts?: boolean;
    agentReceipts?: boolean;
    failFirstFinalCheck?: boolean;
    delaySubmit?: Promise<void>;
    loseAck?: boolean;
  } = {},
) {
  const submissions: Submission[] = [];
  const submitted = Promise.withResolvers();
  let failFinalCheck = options.failFirstFinalCheck;
  const provider = async (method: string, params: Record<string, unknown>) => {
    if (method === 'thread/read') {
      if (submissions.length && failFinalCheck) {
        failFinalCheck = false;
        throw Error('temporary access failure');
      }
      return { thread: { id: session, cwd: project } };
    }
    if (method === 'thread/queue/add') {
      await options.delaySubmit;
      const id = params.clientUserMessageId as string;
      const input = (params.input as { text: string }[])[0].text;
      submissions.push({ id, input, time: clock(), startedAt: 100 });
      submitted.resolve();
      if (options.loseAck) throw Error('reply lost');
      return { queuedSubmission: { id: 'queue-' + id, clientUserMessageId: id } };
    }
    if (method === 'thread/turns/list') {
      expect(params.threadId).toBe(session);
      expect(params.itemsView).toBe('full');
      const data = submissions.map(({ id, input, time, startedAt }) => {
        const observed = state(clock() - time, input);
        if (observed === 'read_failed') throw Error('cannot read PRIVATE');
        return {
          id: 'turn-' + id,
          startedAt,
          ...observed,
          items: [{ type: 'userMessage', clientId: id }, ...(observed.items ?? [])],
        };
      });
      return {
        nextCursor: null,
        data: [
          {
            id: 'other',
            status: 'failed',
            completedAt: 102,
            error: exhausted,
            items: [{ type: 'userMessage', clientId: 'other' }, commentary('正在核对其他记录。')],
          },
          ...data,
        ],
      };
    }
    return { data: [], nextCursor: null };
  };
  const rpc: Rpc = {
    request: vi.fn(provider),
    close() {},
    notify() {},
    onMessage() {},
    respond() {},
    reject() {},
    onClose() {},
  };
  const desktop = createDesktopQueue(
    async () => (options.offline ? 'not_loaded' : { executable: 'isolated', identity: 'test' }),
    () => rpc,
  );
  const worker = codex(home, desktop);
  if (options.agentReceipts === false) delete worker.intakeReceipt;
  const replies: { text: string; id: string; at: number }[] = [];
  const history: HistoryRow[] = [];
  const log = vi.fn();
  let current = true;
  let connected = true;
  const deliver = vi.fn(async (target: SendTarget, text: string) => {
    if (!target.isCurrent()) return;
    replies.push({ id: target.id, text, at: clock() });
    target.onSent(text, Date.now());
  });
  const receive = bridge(
    new Map([[worker.id, worker]]),
    async row => {
      history.push(row);
    },
    log,
  );
  function start(text = 'fixture', id = 'direct-user'): Promise<void> {
    const event: InboundMessage = {
      chat: { robotId: 'robot', chatId: id },
      messageId: 'platform-event',
      text,
      replyTarget: { type: id === 'direct-user' ? 'direct' : 'group', id, robotCode: 'PRIVATE' },
    };
    return receive(
      {
        binding: { id: 'binding', agent: worker.id, sessionId: session, robotId: 'robot' },
        channelId: 'test',
        connection: {
          async connect() {},
          async disconnect() {},
          isConnected: () => connected,
          sendMessage: deliver,
          executionReceipts: options.receipts ?? true,
        },
        current: () => current,
      },
      event,
    );
  }
  return {
    submissions,
    submitted: submitted.promise,
    deliver,
    history,
    log,
    start,
    replies,
    text: () => replies.map(reply => reply.text),
    revoke: () => {
      current = false;
    },
    disconnect: () => {
      connected = false;
    },
  };
}

it('starts 10 seconds at confirmed forwarding and sends only the latest safe same-turn stage', async () => {
  const release = Promise.withResolvers<void>();
  const f = fixture(
    elapsed =>
      elapsed >= 11_000
        ? {
            status: 'completed',
            completedAt: 112,
            items: [answer('result')],
          }
        : {
            status: 'interrupted',
            completedAt: null,
            items: [
              commentary('正在核对昨天的记录。'),
              commentary('正在检查缺失字段。'),
              commentary('正在整理包含 token PRIVATE 的回复。'),
              { type: 'reasoning', phase: 'commentary', text: '正在读取请求。' },
              { type: 'commandExecution', phase: 'commentary', text: '正在整理结果。' },
              answer('not terminal yet'),
            ],
          },
    { delaySubmit: release.promise },
  );
  const task = f.start();
  expect(f.text()).toEqual([intake]);
  await advance(800);
  release.resolve();
  await f.submitted;
  await advance(9_999);
  expect(f.text()).toEqual([intake]);
  await advance(1);
  expect(f.text()).toEqual([intake, 'Codex 最新进度 · 正在检查缺失字段。']);
  expect(f.replies[1].at - f.submissions[0].time).toBe(10_000);
  await advance(1_400);
  await task;
  expect(f.text()).toEqual([intake, 'Codex 最新进度 · 正在检查缺失字段。', 'result']);
  expect(f.history.filter(row => row.type === 'out').map(row => row.text)).toEqual(f.text());
  expect(JSON.stringify(f.history)).not.toContain('PRIVATE');
});

it.each([
  {
    name: 'retry succeeds',
    terminal: { status: 'completed', completedAt: 112, items: [answer('recovered')] },
    expected: 'recovered',
  },
  {
    name: 'retry exhausts',
    terminal: { status: 'failed', completedAt: 112, error: exhausted },
    expected: networkFailure,
  },
])(
  'keeps monitoring through temporary reads and network retries until $name',
  async ({ terminal, expected }) => {
    const f = fixture(elapsed =>
      elapsed >= 11_000
        ? terminal
        : elapsed >= 9_800 && elapsed <= 10_100
          ? 'read_failed'
          : { status: 'interrupted', completedAt: null, error: retry },
    );
    const task = f.start();
    await f.submitted;
    await advance(10_000);
    expect(f.text()).toEqual([intake, waiting]);
    await advance(2_000);
    await task;
    expect(f.text()).toEqual([intake, waiting, expected]);
    expect(f.log.mock.calls.flat()).not.toContain('PRIVATE');
  },
);

it.each([
  {
    name: 'early success',
    until: 5_000,
    terminal: { status: 'completed', completedAt: 105, items: [answer('result')] },
    expected: 'result',
  },
  {
    name: 'boundary success',
    until: 10_000,
    terminal: { status: 'completed', completedAt: 110, items: [answer('result')] },
    expected: 'result',
  },
  {
    name: 'proved interruption',
    until: 5_000,
    terminal: { status: 'interrupted', completedAt: 105 },
    expected: interrupted,
  },
  {
    name: 'exhausted retries',
    until: 5_000,
    terminal: { status: 'failed', completedAt: 105, error: exhausted },
    expected: networkFailure,
  },
  {
    name: 'unknown failure reason',
    until: 5_000,
    terminal: { status: 'failed', completedAt: 105, error: { message: 'PRIVATE' } },
    expected: genericFailure,
  },
])(
  'uses the terminal result before any progress on $name',
  async ({ until, terminal, expected }) => {
    const f = fixture(elapsed =>
      elapsed >= until
        ? terminal
        : {
            status: 'interrupted',
            completedAt: null,
            error: retry,
            items: [commentary('正在核对记录。')],
          },
    );
    const task = f.start();
    await f.submitted;
    await advance(until === 10_000 ? until : until + 600);
    await task;
    expect(f.text()).toEqual([intake, expected]);
    await advance(11_000);
    expect(f.text()).toEqual([intake, expected]);
  },
);

it('keeps the original offline and timeout outcomes, without resubmitting', async () => {
  const offline = fixture(() => ({ status: 'inProgress' }), { offline: true });
  await offline.start();
  expect(offline.text()).toEqual([intake, '请在 Codex Desktop 打开该会话后重发。']);
  expect(offline.submissions).toEqual([]);
  const f = fixture(() => 'read_failed');
  const task = f.start();
  await f.submitted;
  await advance(10_000);
  expect(f.text()).toEqual([intake, waiting]);
  await advance(30 * 60_000);
  await task;
  expect(f.text()).toEqual([intake, waiting, '本次结果未知，请在桌面查看。']);
  expect(f.submissions).toHaveLength(1);
});

it('waits for corroboration when the submit response was lost', async () => {
  const f = fixture(() => 'read_failed', { loseAck: true });
  const task = f.start();
  await f.submitted;
  await advance(11_000);
  expect(f.text()).toEqual([intake]);
  await advance(30 * 60_000);
  await task;
  expect(f.text()).toEqual([intake, '本次结果未知，请在桌面查看。']);
  expect(f.submissions).toHaveLength(1);
});

it.each(['revoke', 'disconnect'] as const)(
  'keeps deliveries independent and drops stale replies on %s',
  async invalidation => {
    const f = fixture(elapsed =>
      elapsed >= 11_000
        ? {
            status: 'completed',
            completedAt: 111,
            items: [answer('result')],
          }
        : { status: 'interrupted', completedAt: null },
    );
    const firstReceipt = Promise.withResolvers<void>();
    f.deliver.mockImplementationOnce(() => firstReceipt.promise);
    const first = f.start('same', 'direct-user');
    const second = f.start('same', 'group-chat');
    await vi.waitFor(() => expect(f.submissions).toHaveLength(2));
    expect(new Set(f.submissions.map(item => item.id)).size).toBe(2);
    expect(f.replies).toMatchObject([{ id: 'group-chat', text: intake }]);
    f[invalidation]();
    await advance(12_000);
    firstReceipt.resolve();
    await Promise.all([first, second]);
    expect(f.replies).toMatchObject([{ id: 'group-chat', text: intake }]);
  },
);

it('gives the final reply priority if progress is still waiting to be submitted', async () => {
  const f = fixture(elapsed =>
    elapsed >= 11_000
      ? {
          status: 'completed',
          completedAt: 111,
          items: [answer('result')],
        }
      : { status: 'inProgress' },
  );
  const release = Promise.withResolvers<void>();
  const original = f.deliver.getMockImplementation()!;
  f.deliver.mockImplementation(async (target, text) => {
    if (text === waiting) await release.promise;
    await original(target, text);
  });
  const task = f.start();
  await f.submitted;
  await advance(11_500);
  expect(f.text()).toEqual([intake, 'result']);
  release.resolve();
  await task;
  expect(f.text()).toEqual([intake, 'result']);
});

it('suppresses progress while rechecking a terminal result after a temporary read failure', async () => {
  const f = fixture(
    elapsed =>
      elapsed >= 10_000
        ? { status: 'completed', completedAt: 110, items: [answer('result')] }
        : { status: 'inProgress', items: [commentary('正在核对记录。')] },
    { failFirstFinalCheck: true },
  );
  const task = f.start();
  await f.submitted;
  await advance(10_000);
  expect(f.text()).toEqual([intake]);
  await advance(700);
  await task;
  expect(f.text()).toEqual([intake, 'result']);
});

it.each([{ receipts: false }, { agentReceipts: false }])(
  'requires both receipt capabilities with %j',
  async options => {
    const f = fixture(
      elapsed =>
        elapsed >= 11_000
          ? {
              status: 'completed',
              completedAt: 111,
              items: [answer('result')],
            }
          : { status: 'inProgress' },
      options,
    );
    const task = f.start();
    await f.submitted;
    await advance(12_000);
    await task;
    expect(f.text()).toEqual(['result']);
  },
);
