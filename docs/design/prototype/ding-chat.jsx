import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCheck,
  CircleCheck,
  CircleStop,
  CircleX,
  Inbox,
  ListTree,
  MessagesSquare,
  Pause,
  Play,
  RotateCcw,
  Send,
  SquareTerminal,
  Timer,
  UserRound,
} from 'lucide-react';
import { Button } from '../../../src/web/client/components/ui/new-york';
import { logos } from './data';
import './ding-chat.css';

const example = '检查一下昨天的采集记录，哪些字段还需要补齐？';
const bot = 'Codex 联调机器人 A';
const scenarios = {
  progress: '有进度',
  quiet: '暂无进度',
  failure: '执行失败',
  interrupted: '执行中断',
  lateFailure: '继续监测后失败',
  quick: '提前完成',
  offline: '未能启动',
  timeout: '等待超时',
};
const scenarioKeys = Object.keys(scenarios);
const forwardedAt = 800;
const checkAt = forwardedAt + 10_000;

function outcome(scenario, text) {
  if (scenario === 'offline')
    return {
      at: 1400,
      icon: CircleX,
      title: '未能启动',
      detail: '未找到打开的绑定会话',
      tone: 'error',
      message: '请在 Codex Desktop 打开该会话后重发。',
    };
  if (scenario === 'failure' || scenario === 'lateFailure')
    return {
      at: scenario === 'failure' ? 3200 : 15700,
      icon: CircleX,
      title: '本轮执行失败',
      tone: 'error',
      detail: '已确认失败，返回处理错误',
      receiptDetail: '重试已结束，立即通知失败',
      message: 'Codex 处理失败，请在电脑上查看原会话。',
      receipt: 'Codex 执行失败，重试后仍无法连接服务。请在 Codex Desktop 查看原会话。',
    };
  if (scenario === 'interrupted')
    return {
      at: 5300,
      icon: CircleStop,
      title: '本轮执行中断',
      tone: 'error',
      detail: '当前版本未立即通知中断',
      receiptDetail: '已核实中断和结束时间',
      receipt: 'Codex 本次执行已中断。请在 Codex Desktop 查看原会话。',
    };
  if (scenario === 'timeout')
    return {
      at: 18000,
      icon: Timer,
      title: '等待结果超时',
      detail: '模拟等待超时，结果未知',
      tone: 'wait',
      message: '本次结果未知，请在桌面查看。',
    };
  return {
    at: scenario === 'quick' ? 7500 : 14300,
    icon: CircleCheck,
    title: '结果已回复到钉钉',
    detail: '已收到本轮结果并发回原聊天',
    tone: 'success',
    message:
      text === example
        ? '已检查昨天的采集记录。还需要补齐粉丝数、点赞数和评论数，已有的 0 值可以保留。'
        : '本轮模拟已完成。实际使用时，这里会显示 Codex 的回复。',
  };
}

// All timestamps are relative to sending. A terminal event wins ties with the check.
function eventsFor({ scenario, text }) {
  const events = [
    { at: 0, icon: Send, title: '钉钉发出消息', message: text, mine: true },
    {
      at: 200,
      icon: Inbox,
      title: '桥接器收到消息',
      detail: '钉钉暂无回复',
      receiptDetail: '立即回复接收回执',
      receipt: '桥接器已收到消息，正在转交 Codex。',
    },
  ];
  const end = outcome(scenario, text);
  if (scenario === 'offline') return [...events, end];
  events.push({
    at: forwardedAt,
    icon: CheckCheck,
    title: '已转发给 Codex',
    detail: 'Desktop 已接收，等待结果',
    receiptDetail: '从此刻起计时 10 秒',
  });
  if (scenario === 'progress') {
    const demo = text === example;
    events.push(
      {
        at: 3400,
        icon: SquareTerminal,
        title: demo ? '开始核对记录' : '开始读取请求',
        summary: demo ? '正在核对昨天的采集记录。' : '正在读取本轮请求。',
      },
      {
        at: 8700,
        icon: SquareTerminal,
        title: demo ? '已核对 246 条记录' : '开始整理回复',
        summary: demo ? '已核对 246 条记录，正在检查缺失字段。' : '已读完本轮请求，正在整理回复。',
      },
    );
  }
  if (end.at > checkAt) {
    const latest = events.findLast(event => event.summary && event.at <= checkAt);
    events.push({
      at: checkAt,
      icon: Timer,
      title: '转发满 10 秒',
      detail: '当前版本继续等待结果',
      receiptDetail: latest ? '已发送最新进度摘要' : '暂无进度，继续监测',
      receipt: latest
        ? 'Codex 最新进度 · ' + latest.summary
        : 'Codex 已接收消息，暂未检测到执行进展，正在继续监测。',
    });
  }
  return [...events, end];
}

function clock(ms) {
  const d = new Date(ms);
  return (
    [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':') +
    '.' +
    String(d.getMilliseconds()).padStart(3, '0')
  );
}

const seconds = ms => (ms / 1000).toFixed(1) + ' 秒';
function makeRound(scenario, text, start) {
  const events = eventsFor({ scenario, text });
  return { scenario, start, events, duration: events.at(-1).at };
}

function BotAvatar() {
  return <img className="size-9 shrink-0 rounded-[10px]" src={logos.dingtalk} alt="钉钉" />;
}

export function DingChat() {
  const [rounds, setRounds] = useState(() =>
    scenarioKeys.map(key => makeRound(key, example, new Date().setHours(10, 24, 16, 0))),
  );
  const [index, setIndex] = useState(0);
  const round = rounds[index];
  const { events, duration, scenario, start } = round;
  const [position, setPosition] = useState(duration);
  const [playing, setPlaying] = useState(false);
  const [showReceipts, setShowReceipts] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [draft, setDraft] = useState('');
  const chat = useRef(null);
  const trace = useRef(null);
  const input = useRef(null);
  const active = events.findLastIndex(event => event.at <= position);
  const current = events[active];
  const elapsed = useRef(0);

  useEffect(() => {
    document.title = '钉钉聊天模拟 · SessionToBot';
  }, []);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const time = Math.min(duration, elapsed.current + (now - last) * speed);
      last = now;
      elapsed.current = time;
      setPosition(time);
      if (time >= duration) setPlaying(false);
    }, 40);
    return () => clearInterval(timer);
  }, [playing, round, speed, duration]);

  useLayoutEffect(() => {
    chat.current.scrollTop = chat.current.scrollHeight;
    trace.current.querySelector('[aria-current]').scrollIntoView({ block: 'nearest' });
  }, [active, round, showReceipts]);

  function seek(time, play = false) {
    elapsed.current = time;
    setPosition(time);
    setPlaying(play);
  }
  function selectRound(id) {
    setIndex(id);
    seek(rounds[id].duration);
  }
  function send() {
    if (!draft.trim()) return;
    setRounds([...rounds, makeRound(scenario, draft.trim(), Date.now())]);
    setIndex(rounds.length);
    setDraft('');
    seek(0, true);
    input.current.focus();
  }

  return (
    <div className="ding-sim">
      <header className="flex items-center gap-4 border-b px-5">
        <Button size="sm" variant="ghost" asChild>
          <a href="?demo">
            <ArrowLeft />
            管理页
          </a>
        </Button>
        <span className="h-4 border-l" />
        <h1>钉钉聊天模拟</h1>
        <span className="ding-offline">离线演示</span>
        <div className="ding-modes ml-auto flex" role="group" aria-label="回执对比">
          <button aria-pressed={!showReceipts} onClick={() => setShowReceipts(false)}>
            当前版本
          </button>
          <button aria-pressed={showReceipts} onClick={() => setShowReceipts(true)}>
            拟新增回执
          </button>
        </div>
        <span className="h-4 border-l" />
        <label className="flex items-center gap-2 text-[13px]">
          模拟场景
          <select
            aria-label="模拟场景"
            value={scenario}
            onChange={e =>
              selectRound(rounds.findLastIndex(item => item.scenario === e.target.value))
            }
          >
            {Object.entries(scenarios).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </header>
      <div className="ding-columns">
        <section className="ding-conversation" aria-label="钉钉聊天">
          <div className="ding-heading">
            <BotAvatar />
            <div>
              <h2>
                {bot}
                <span>机器人</span>
              </h2>
              <small>DevOps</small>
            </div>
            <div className="ml-auto flex items-center gap-2 text-[13px] text-muted-foreground">
              <img src={logos.codex} alt="" className="size-4" />
              已绑定 Codex
            </div>
          </div>
          <div ref={chat} className="ding-log" role="log" aria-label="本轮消息">
            {events.slice(0, active + 1).map(({ at, mine, receipt, message }) => {
              const body = showReceipts && receipt ? receipt : message;
              return (
                body && (
                  <div key={at} className="ding-message" data-mine={!!mine}>
                    {mine ? (
                      <span className="ding-me" aria-label="我">
                        <UserRound size={19} />
                      </span>
                    ) : (
                      <BotAvatar />
                    )}
                    <div>
                      <time>{clock(start + at)}</time>
                      <p>{body}</p>
                    </div>
                  </div>
                )
              );
            })}
          </div>
          <div className="ding-compose">
            <textarea
              ref={input}
              aria-label="输入模拟消息"
              placeholder={'发送给 ' + bot}
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing &&
                  e.keyCode !== 229
                ) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <div className="flex items-center gap-3">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setDraft(example);
                  input.current.focus();
                }}
              >
                <MessagesSquare />
                填入示例
              </Button>
              <small className="ml-auto">Enter 发送 · Shift + Enter 换行</small>
              <Button size="sm" className="ding-send" disabled={!draft.trim()} onClick={send}>
                发送
                <Send />
              </Button>
            </div>
          </div>
        </section>
        <section className="ding-trace" aria-label="对话时间轴">
          <div className="ding-heading">
            <ListTree size={18} />
            <h2>对话时间轴</h2>
            <select
              className="ml-auto"
              aria-label="查看对话轮次"
              value={index}
              onChange={e => selectRound(Number(e.target.value))}
            >
              {rounds.map((r, i) => (
                <option key={i} value={i}>
                  {i < scenarioKeys.length ? '示例' : '第 ' + (i - scenarioKeys.length + 1) + ' 轮'}{' '}
                  · {scenarios[r.scenario]}
                </option>
              ))}
            </select>
          </div>
          <div className="ding-events" ref={trace}>
            <div className="ding-stamp flex items-center justify-between">
              <small>模拟时间</small>
              <small>距发送</small>
            </div>
            <ol>
              {events.map(
                ({ at, icon: Icon, title, summary, detail = summary, receiptDetail, tone }, i) => (
                  <li key={at}>
                    <button
                      className="ding-step"
                      data-tone={tone}
                      data-future={i > active}
                      aria-current={i === active ? 'step' : undefined}
                      onClick={() => seek(at)}
                      aria-label={'定位到' + title + '，距发送 ' + seconds(at)}
                    >
                      <span className="ding-node">
                        <Icon size={16} />
                      </span>
                      <span>
                        <time>{clock(start + at)}</time>
                        <strong>
                          {i > active && '预设 · '}
                          {title}
                        </strong>
                        {detail && (
                          <small>{showReceipts && receiptDetail ? receiptDetail : detail}</small>
                        )}
                      </span>
                      <span className="ding-offset">+{seconds(at)}</span>
                    </button>
                  </li>
                ),
              )}
            </ol>
          </div>
          <div className="ding-play">
            <div className="flex items-center justify-between gap-1">
              <span role="status" data-tone={current.tone}>
                {current.title}
              </span>
              <small className="tabular-nums">
                {seconds(position)} / {seconds(duration)}
              </small>
            </div>
            <input
              type="range"
              aria-label="回放进度"
              min="0"
              max={duration}
              step="10"
              value={Math.round(position / 10) * 10}
              onChange={e => seek(Number(e.target.value))}
            />
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => seek(0, true)}>
                <RotateCcw />
                回放
              </Button>
              {position < duration && (
                <Button variant="ghost" size="sm" onClick={() => setPlaying(!playing)}>
                  {playing ? (
                    <>
                      <Pause />
                      暂停
                    </>
                  ) : (
                    <>
                      <Play />
                      继续
                    </>
                  )}
                </Button>
              )}
              <select
                className="ml-auto"
                aria-label="回放速度"
                value={speed}
                onChange={e => setSpeed(Number(e.target.value))}
              >
                {[1, 2, 4].map(n => (
                  <option key={n} value={n}>
                    {n}×
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>
      </div>
      <footer>
        {showReceipts
          ? '转发 10 秒后检查本轮进度。确认失败或中断时立即提示。'
          : '当前版本仅在获得结果或错误后回复。'}
        仅离线模拟，时间为示例，刷新后清空记录。
      </footer>
    </div>
  );
}
