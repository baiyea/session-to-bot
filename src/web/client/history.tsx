import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CircleAlert, RefreshCw } from 'lucide-react';
import type { Data } from '../../core/commands';
import { call, historyRequest } from './requests';
import { Logo } from './controls';
import {
  Button,
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
  Spinner,
} from './components/ui/new-york';

type Page = Data<'channel.message.list'>;
export function History({
  robot,
  bindingId,
  preview = false,
}: {
  robot: Data<'channel.robot.show'>;
  bindingId?: string;
  preview?: boolean;
}) {
  const [page, setPage] = useState<Page>();
  const [error, fail] = useState('');
  const [retry, reload] = useState(0);
  const [paging, wait] = useState(false);
  const expanded = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const offset = useRef<number | undefined>(undefined);
  const retryFocus = useRef(false);
  const nearEnd = useRef(true);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const fresh = await call(historyRequest(robot.id, bindingId, undefined, preview ? 4 : 50));
        if (!active || expanded.current) return;
        setPage(fresh);
        fail('');
        timer = setTimeout(read, 8000);
      } catch (e) {
        if (active && !expanded.current) fail((e as Error).message);
      }
    }
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [robot.id, bindingId, preview, retry]);
  useLayoutEffect(() => {
    const area = scroll.current;
    if (!area) return;
    if (retryFocus.current) {
      retryFocus.current = false;
      if (document.activeElement === document.body) area.focus();
    }
    if (offset.current !== undefined || nearEnd.current)
      area.scrollTop = area.scrollHeight - (offset.current ?? 0);
    offset.current = undefined;
  }, [page]);
  async function older() {
    if (!page?.nextCursor || paging) return;
    expanded.current = true;
    wait(true);
    fail('');
    try {
      const next = await call(historyRequest(robot.id, bindingId, page.nextCursor));
      const area = scroll.current;
      if (area) {
        offset.current = area.scrollHeight - area.scrollTop;
        area.focus();
      }
      setPage({ ...next, items: [...page.items, ...next.items] });
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  if (error && !expanded.current)
    return (
      <Empty className="border mt-4">
        <EmptyMedia variant="icon">
          <CircleAlert />
        </EmptyMedia>
        <EmptyTitle>暂时无法读取对话记录</EmptyTitle>
        <EmptyDescription>{error}</EmptyDescription>
        <Button
          variant="outline"
          onClick={() => {
            fail('');
            setPage(undefined);
            retryFocus.current = true;
            reload(n => n + 1);
          }}
        >
          <RefreshCw />
          重新加载
        </Button>
      </Empty>
    );
  if (!page)
    return (
      <p role="status" className="muted flex gap-2 p-5 justify-center">
        <Spinner />
        正在读取对话记录…
      </p>
    );
  const rows = page.items.toReversed();
  if (preview)
    return rows.length ? (
      rows.map((m, i) => (
        <div className="event" key={i}>
          <Logo id={robot.channelId} />
          <strong className="truncate" title={m.type === 'in' ? '收到' : '已提交'}>
            {m.type === 'in' ? '收到' : '已提交'}
          </strong>
          <span className="truncate">{m.text}</span>
          <time title={new Date(m.time).toLocaleString('zh-CN')}>
            {new Date(m.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
          </time>
        </div>
      ))
    ) : (
      <p className="muted p-6 text-center">暂无机器人收发记录</p>
    );
  return (
    <>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {page.nextCursor && (
        <Button variant="outline" className="my-3" disabled={paging} onClick={older}>
          {paging ? '正在读取…' : error ? '重试加载更早消息' : '查看更早消息'}
        </Button>
      )}
      {expanded.current && (
        <Button
          variant="ghost"
          disabled={paging}
          onClick={() => {
            expanded.current = false;
            nearEnd.current = true;
            fail('');
            reload(n => n + 1);
          }}
        >
          返回最新消息
        </Button>
      )}
      <div
        role="group"
        aria-label="机器人消息列表"
        className="history overflow-auto"
        ref={scroll}
        tabIndex={0}
        onScroll={e => {
          const a = e.currentTarget;
          nearEnd.current = a.scrollHeight - a.scrollTop - a.clientHeight < 32;
        }}
      >
        {!rows.length && (
          <Empty className="mt-6 min-h-64 border">
            <EmptyTitle>暂无对话记录</EmptyTitle>
            <EmptyDescription>消息经机器人收发后会显示在这里。</EmptyDescription>
          </Empty>
        )}
        {rows.map((m, i) => {
          const incoming = m.type === 'in';
          return (
            <article key={rows.length - i} className={incoming ? 'mt-7 text-right' : 'mt-7'}>
              <div className={'flex items-center gap-2 ' + (incoming ? 'flex-row-reverse' : '')}>
                <Logo id={robot.channelId} className="size-6 rounded-md" />
                <strong>{incoming ? robot.name : '机器人发出'}</strong>
                <small>
                  {incoming ? '收到' : '已提交'} · {m.chatId} ·{' '}
                  {new Date(m.time).toLocaleString('zh-CN')}
                  {!bindingId && ' · 绑定 ' + m.bindingId.slice(-6)}
                </small>
              </div>
              <p
                className={
                  'whitespace-pre-wrap mt-2! ' +
                  (incoming
                    ? 'ml-auto! w-fit rounded-xl rounded-tr-sm bg-muted px-4 py-2.5 text-left'
                    : 'ml-8! leading-relaxed')
                }
              >
                {m.text}
              </p>
            </article>
          );
        })}
      </div>
    </>
  );
}
