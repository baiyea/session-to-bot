import { useState, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import type { Data } from '../../core/commands';
import { login, call, historyRequest } from './requests';
import { Modal, Search } from './components/workspace-ui';
import { Icon } from './components/icons';
import { Button } from './components/ui/button';
import { ChannelForm } from './components/channel-form';
import { ChannelQRCode } from './components/channel-qrcode';
import { ChannelPin } from './components/channel-pin';
import './style.css';

type Robot = Data<'channel.robot.show'>;
type Platform = Data<'channel.list'>[number];
type Auth = Data<'channel.robot.add'>;
const statusLabels = {
  connected: '已连接',
  stopped: '离线',
  disconnected: '连接中',
  error: '连接失败',
};
function Setup({
  platform,
  robot,
  close,
  saved,
}: {
  platform: Platform;
  robot?: Robot;
  close: () => void;
  saved: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [pending, setPending] = useState<Extract<Auth, { id: string }>>();
  async function perform(request: () => Promise<Auth>) {
    setBusy(true);
    setError('');
    try {
      const result = await request();
      if (result.state === 'success') saved(result.robot.id);
      else if ('id' in result) setPending(result);
      else {
        setPending(undefined);
        setError(result.message);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (pending?.state !== 'waiting' || busy || error) return;
    const timer = setTimeout(
      () => void perform(() => call({ command: 'auth.status', data: { id: pending.id } })),
      1100,
    );
    return () => clearTimeout(timer);
  }, [pending, busy, error]);
  function cancel() {
    if (pending) void call({ command: 'auth.cancel', data: { id: pending.id } }).catch(() => {});
    close();
  }
  return (
    <Modal title={(robot ? '更新' : '添加') + platform.name + '机器人'} close={cancel} busy={busy}>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      {pending ? (
        <>
          <ChannelQRCode url={pending.url} />
          <p className="text-center">请在手机上确认授权</p>
          {pending.state === 'pin_required' && (
            <ChannelPin
              busy={busy}
              submit={pin =>
                void perform(() => call({ command: 'auth.pin', data: { id: pending.id, pin } }))
              }
            />
          )}
          <Button variant="outline" disabled={busy} onClick={cancel}>
            取消授权
          </Button>
        </>
      ) : (
        <>
          <p className="muted">凭据仅保存在本机。保存后可单独选择原会话。</p>
          <ChannelForm
            fields={platform.fields}
            busy={busy}
            submit={input =>
              void perform(() =>
                robot
                  ? call({
                      command: 'channel.robot.update',
                      data: { platform: platform.id, robotId: robot.id, input },
                    })
                  : call({ command: 'channel.robot.add', data: { platform: platform.id, input } }),
              )
            }
          />
        </>
      )}
    </Modal>
  );
}
function BindDialog({
  robot,
  agents,
  close,
  done,
}: {
  robot: Robot;
  agents: Data<'agents.list'>;
  close: () => void;
  done: () => void;
}) {
  const [agent, choose] = useState(agents[0]?.id),
    [query, filter] = useState('');
  const [items, set] = useState<Data<'agents.session.list'>>(),
    [error, fail] = useState(''),
    [busy, wait] = useState(false);
  const [target, select] = useState('');
  useEffect(() => {
    let active = true;
    set(undefined);
    select('');
    fail('');
    call({ command: 'agents.session.list', data: { agent } })
      .then(value => {
        if (active) set(value);
      })
      .catch(e => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [agent]);
  const visible = items?.filter(s =>
    (s.name + s.id + s.cwd).toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <Modal title={'绑定 · ' + robot.name} close={close} busy={busy}>
      <div className="flex gap-2 my-4">
        {agents.map(a => (
          <Button
            disabled={busy}
            key={a.id}
            variant={a.id === agent ? 'default' : 'outline'}
            onClick={() => choose(a.id)}
          >
            {a.name}
          </Button>
        ))}
      </div>
      <Search label="搜索原会话或目录" value={query} change={filter} />
      <div className="my-3 max-h-72 overflow-auto">
        {!visible && !error && <p>正在读取会话…</p>}
        {visible?.length === 0 && <p>没有匹配的会话</p>}
        {visible?.map(s => (
          <button
            key={s.id}
            className="item"
            aria-pressed={target === s.id}
            disabled={busy}
            onClick={() => select(s.id)}
          >
            <strong>{s.name}</strong>
            <small>
              {s.cwd} · {s.id}
            </small>
          </button>
        ))}
      </div>
      <p className="muted">
        可使用机器人的成员会共享原会话上下文和本机权限，请核对会话 ID 与目录。
      </p>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <Button
          disabled={!visible?.some(s => s.id === target) || busy}
          onClick={async () => {
            wait(true);
            try {
              await call({
                command: 'channel.bind',
                data: { agent, sessionId: target, robotId: robot.id },
              });
              done();
            } catch (e) {
              fail((e as Error).message);
            } finally {
              wait(false);
            }
          }}
        >
          确认绑定
        </Button>
      </div>
    </Modal>
  );
}
function History({ id }: { id: string }) {
  const expanded = useRef(false);
  const [page, set] = useState<Data<'channel.message.list'>>(),
    [error, fail] = useState(''),
    [busy, wait] = useState(false);
  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const result = await call(historyRequest(id));
        if (active && !expanded.current) {
          set(result);
          fail('');
        }
      } catch (e) {
        if (active) fail((e as Error).message);
      }
    }
    void refresh();
    const timer = setInterval(() => {
      if (!expanded.current) void refresh();
    }, 8000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id]);
  return (
    <section className="mt-8">
      <h2>聊天记录</h2>
      {error && <p role="alert">{error}</p>}
      {!page && !error && <p>正在读取…</p>}
      {page?.items.length === 0 && <p className="empty">暂无聊天记录</p>}
      {page?.items.map((r, i) => (
        <article key={i} className="py-4 border-b border-neutral-200">
          <small>
            {r.type === 'in' ? '收到' : '已提交'} · {new Date(r.time).toLocaleString()} · {r.chatId}
          </small>
          <p className="whitespace-pre-wrap mt-1">{r.text}</p>
        </article>
      ))}
      {page?.nextCursor && (
        <Button
          variant="outline"
          className="mt-4"
          disabled={busy}
          onClick={async () => {
            wait(true);
            expanded.current = true;
            try {
              const older = await call(historyRequest(id, page.nextCursor));
              set({ ...older, items: [...page.items, ...older.items] });
            } catch (e) {
              fail((e as Error).message);
            } finally {
              wait(false);
            }
          }}
        >
          查看更早记录
        </Button>
      )}
    </section>
  );
}
async function snapshot() {
  const [status, channels, agents, robots, bindings] = await Promise.all([
    call({ command: 'status' }),
    call({ command: 'channel.list' }),
    call({ command: 'agents.list' }),
    call({ command: 'channel.robot.list' }),
    call({ command: 'channel.binding.list' }),
  ]);
  return { status, channels, agents, robots, bindings };
}
function App() {
  const [data, set] = useState<Awaited<ReturnType<typeof snapshot>>>();
  const [selected, select] = useState(''),
    [error, fail] = useState(''),
    [notice, notify] = useState(''),
    [busy, wait] = useState(false);
  const [setup, show] = useState<{ platform: Platform; robot?: Robot }>(),
    [binding, bind] = useState<Robot>();
  const [query, search] = useState('');
  async function run(action?: () => Promise<unknown>, message = '') {
    wait(true);
    fail('');
    notify('');
    try {
      await action?.();
      set(await snapshot());
      notify(message);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void run();
  }, []);
  useEffect(() => {
    if (!data || busy || setup || binding) return;
    let active = true;
    const timer = setInterval(
      () =>
        snapshot()
          .then(v => {
            if (active) set(v);
          })
          .catch(e => {
            if (active) fail(e.message);
          }),
      6000,
    );
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [data, busy, setup, binding]);
  const robot = data?.robots.find(r => r.id === selected) ?? data?.robots[0];
  const link = data?.bindings.find(b => b.robotId === robot?.id);
  const platform = data?.channels.find(c => c.id === robot?.channelId);
  const running = data?.status.running;
  return (
    <>
      <header className="spread top">
        <strong className="flex items-center gap-2">
          <Icon name="bot" />
          SessionToBot
        </strong>
        <div className="flex items-center gap-4">
          {data && (
            <span className="status" data-state={running ? 'running' : 'stopped'}>
              {running ? '桥接运行中' : '桥接已停止'}
            </span>
          )}
          <Button
            disabled={busy || !data}
            variant="outline"
            onClick={() => void run(() => call({ command: running ? 'stop' : 'start' }))}
          >
            {running ? '停止桥接' : '启动桥接'}
          </Button>
        </div>
      </header>
      {error && (
        <div className="warn p-4" role="alert">
          {error}{' '}
          <Button variant="outline" onClick={() => void run()}>
            重试
          </Button>
        </div>
      )}
      {data ? (
        <main className="workspace">
          <aside>
            <div className="spread mb-4">
              <h2>机器人</h2>
              <small>{data.robots.length} 个</small>
            </div>
            <Search label="搜索机器人" value={query} change={search} />
            {data.robots
              .filter(r => r.name.toLowerCase().includes(query.toLowerCase()))
              .map(r => (
                <button
                  key={r.id}
                  className="item"
                  aria-pressed={r.id === robot?.id}
                  onClick={() => {
                    select(r.id);
                    notify('');
                  }}
                >
                  <strong>{r.name}</strong>
                  <small className="status" data-state={r.status}>
                    {data.channels.find(c => c.id === r.channelId)?.name || r.channelId} ·{' '}
                    {statusLabels[r.status]}
                  </small>
                </button>
              ))}
            <div className="grid gap-2 mt-6">
              {data.channels.map(c => (
                <Button
                  key={c.id}
                  variant="outline"
                  disabled={busy}
                  onClick={() => show({ platform: c })}
                >
                  <Icon name="plus" />
                  添加{c.name}机器人
                </Button>
              ))}
            </div>
          </aside>
          <div className="detail">
            {notice && (
              <p className="notice mb-4" role="status">
                {notice}
              </p>
            )}
            {robot ? (
              <>
                <h1>{robot.name}</h1>
                <small>
                  {platform?.name ?? robot.channelId} · {robot.id}
                </small>
                <div className="actions">
                  <Button
                    variant="outline"
                    disabled={busy || !platform}
                    onClick={() =>
                      void run(
                        () => call({ command: 'channel.robot.test', data: { robotId: robot.id } }),
                        '连接测试通过',
                      )
                    }
                  >
                    测试连接
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy || !platform}
                    onClick={() => platform && show({ platform, robot })}
                  >
                    更新凭据
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      if (confirm('删除该机器人及绑定？'))
                        void run(() =>
                          call({ command: 'channel.robot.remove', data: { robotId: robot.id } }),
                        );
                    }}
                  >
                    删除
                  </Button>
                </div>
                <section className="spread link">
                  <div>
                    <strong>{link ? '已绑定原会话' : '尚未绑定会话'}</strong>
                    <p className="muted">
                      {link
                        ? (data.agents.find(a => a.id === link.agent)?.name || link.agent) +
                          ' · ' +
                          link.sessionId
                        : '绑定后开启桥接即可收件'}
                    </p>
                  </div>
                  {link ? (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        if (confirm('解除当前绑定？聊天记录将保留。'))
                          void run(() =>
                            call({
                              command: 'channel.unbind',
                              data: { robotId: robot.id, bindingId: link.id },
                            }),
                          );
                      }}
                    >
                      解绑
                    </Button>
                  ) : (
                    <Button disabled={busy || !platform} onClick={() => bind(robot)}>
                      <Icon name="link-2" />
                      绑定会话
                    </Button>
                  )}
                </section>
                <History key={robot.id} id={robot.id} />
              </>
            ) : (
              <div className="empty-state">
                <Icon name="bot" />
                <h1>添加第一个机器人</h1>
                <p className="muted">选择平台完成接入，再绑定一个已有会话。</p>
              </div>
            )}
          </div>
          {setup && (
            <Setup
              {...setup}
              close={() => show(undefined)}
              saved={id => {
                show(undefined);
                select(id);
                void run(undefined, '机器人已保存');
              }}
            />
          )}
          {binding && (
            <BindDialog
              robot={binding}
              agents={data.agents}
              close={() => bind(undefined)}
              done={() => {
                bind(undefined);
                void run();
              }}
            />
          )}
        </main>
      ) : (
        !error && <p className="p-6">正在连接本机后台…</p>
      )}
    </>
  );
}
const root = createRoot(document.getElementById('root')!);
login()
  .then(() => root.render(<App />))
  .catch(e =>
    root.render(
      <p className="p-6" role="alert">
        {e.message}
      </p>,
    ),
  );
