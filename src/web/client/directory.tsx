import { useLayoutEffect, useRef, useState } from 'react';
import {
  Button,
  Badge,
  ScrollArea,
  SidebarHeader,
  SidebarInput,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from './components/ui/new-york';
import { ChevronDown, Plus, Search, Folder, Link2, RefreshCw } from 'lucide-react';
import { Logo, Hint } from './controls';
import type { Data } from '../../core/commands';
type Platform = Data<'channel.list'>[number];
export type Entry = { id: string; name: string; group: string; peer?: string };
export function Directory({
  positions,
  hidden,
  tab,
  items,
  active,
  groups,
  channels,
  title,
  showResults,
  loading,
  refreshing,
  select,
  open,
  refresh,
  query,
  setQuery,
}: {
  positions: Map<string, number>;
  hidden: boolean;
  tab: string;
  items: Entry[];
  active?: string;
  groups: Map<string, string>;
  channels: Platform[];
  title: string;
  showResults: boolean;
  loading: boolean;
  refreshing: boolean;
  select: (id: string) => void;
  open: (id: string) => void;
  refresh: () => void;
  query: string;
  setQuery: (value: string) => void;
}) {
  const isRobot = tab === 'robot';
  const type = isRobot ? '机器人' : '会话';
  const term = query.trim().toLowerCase();
  const counts = new Map<string, number>();
  const matches = new Map<string, Entry[]>();
  let visible = 0;
  for (const item of items) {
    counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
    if (
      term &&
      ![item.name, item.id, item.group, groups.get(item.group)].some(v =>
        v?.toLowerCase().includes(term),
      )
    )
      continue;
    const group = matches.get(item.group) ?? [];
    group.push(item);
    matches.set(item.group, group);
    visible++;
  }
  const entries = useRef<HTMLDivElement>(null);
  const [collapsed, collapse] = useState<Record<string, boolean>>({});
  useLayoutEffect(() => {
    const viewport = entries.current?.querySelector<HTMLElement>(
      '[data-slot=scroll-area-viewport]',
    );
    if (!viewport) return;
    viewport.scrollTop = positions.get(tab) ?? 0;
    return () => {
      positions.set(tab, viewport.scrollTop);
    };
  }, [tab, positions]);
  const groupId = items.find(i => i.id === active)?.group;
  useLayoutEffect(() => {
    if (groupId !== undefined) collapse(old => ({ ...old, [groupId]: false }));
  }, [tab, active, groupId]);
  useLayoutEffect(() => {
    entries.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }, [tab, active, collapsed, hidden]);
  return (
    <aside
      id="directory"
      hidden={hidden}
      className="flex flex-col overflow-hidden bg-sidebar border-r"
      aria-label={title}
    >
      <SidebarHeader className="gap-3 pt-4 px-3 pb-1">
        <div className="flex items-center gap-2 pl-1.5">
          <h2 className="text-[15px]">{title}</h2>
          {showResults && (
            <Badge variant="secondary" className="rounded-sm px-1.5 bg-zinc-200/60 text-zinc-600">
              {visible}
            </Badge>
          )}
          {!isRobot && showResults && (
            <Hint text="刷新会话">
              <Button
                className="ml-auto"
                variant="ghost"
                size="icon-sm"
                aria-label="刷新会话"
                disabled={refreshing}
                onClick={refresh}
              >
                <RefreshCw />
              </Button>
            </Hint>
          )}
          {isRobot && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label="添加机器人">
                  <Plus />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {channels.map(({ id, name: label }) => (
                  <DropdownMenuItem key={id} onSelect={() => open(id)}>
                    <Logo id={id} className="size-4" />
                    {label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {showResults && (
          <label className="relative">
            <Search className="absolute left-2.5 top-2 size-4 text-muted-foreground" />
            <SidebarInput
              type="search"
              className="pl-8"
              placeholder={isRobot ? '搜索机器人' : '搜索会话或目录'}
              aria-label={'搜索' + type}
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') setQuery('');
              }}
            />
          </label>
        )}
      </SidebarHeader>
      <SidebarContent ref={entries} className="entries overflow-hidden">
        <ScrollArea className="min-h-0 h-full">
          <div className="px-3 pb-4">
            {Array.from(showResults ? groups : []).map(([id, label]) => {
              const group = matches.get(id) ?? [];
              if (!isRobot && !group.length) return null;
              const expanded = query ? true : !collapsed[id];
              return (
                <Collapsible
                  asChild
                  key={id}
                  open={expanded}
                  onOpenChange={v => collapse({ ...collapsed, [id]: !v })}
                >
                  <SidebarGroup aria-label={label} className="p-0 mt-4">
                    <div className="flex items-center mb-2">
                      <SidebarGroupLabel asChild className="gap-2.5 flex-1 min-w-0">
                        <CollapsibleTrigger disabled={!!query} title={isRobot ? label : id}>
                          {isRobot ? <Logo id={id} className="size-4" /> : <Folder />}
                          <span className="truncate">{label}</span>
                          {!query && (
                            <ChevronDown
                              className={'ml-auto size-3.5! ' + (!expanded ? '-rotate-90' : '')}
                            />
                          )}
                        </CollapsibleTrigger>
                      </SidebarGroupLabel>
                      {isRobot && channels.some(c => c.id === id) && (
                        <Hint text={'添加' + label + '机器人'}>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={'添加' + label + '机器人'}
                            onClick={() => open(id)}
                          >
                            <Plus />
                          </Button>
                        </Hint>
                      )}
                    </div>
                    <CollapsibleContent>
                      <SidebarMenu>
                        {group.map(item => {
                          const { name, id: key, peer } = item;
                          const duplicate = (counts.get(name) ?? 0) > 1;
                          const text =
                            name +
                            (duplicate ? ' · ' + key : '') +
                            '，' +
                            (peer ? '已绑定 / ' + peer : '未绑定');
                          return (
                            <SidebarMenuItem key={key}>
                              <Hint text={text} side="right">
                                <SidebarMenuButton
                                  className="item pl-[34px] pr-2.5"
                                  isActive={key === active}
                                  aria-current={key === active}
                                  aria-label={text}
                                  onClick={() => select(key)}
                                >
                                  <span className="truncate flex-1">{name}</span>
                                  {duplicate && <small>{key.slice(-6)}</small>}
                                  {peer && <Link2 className="size-3.5!" />}
                                </SidebarMenuButton>
                              </Hint>
                            </SidebarMenuItem>
                          );
                        })}
                      </SidebarMenu>
                      {!group.length && !term && <p className="muted ml-[34px]">暂无机器人</p>}
                    </CollapsibleContent>
                  </SidebarGroup>
                </Collapsible>
              );
            })}
            {loading && <p className="muted mt-8 text-center">正在读取会话…</p>}
            {showResults && !visible && (!isRobot || term) && (
              <div className="muted mt-8 text-center">
                <p>{term ? '没有匹配的' + type : '暂无可选会话'}</p>
                {term && (
                  <Button variant="link" size="sm" onClick={() => setQuery('')}>
                    清除搜索
                  </Button>
                )}
              </div>
            )}
          </div>
        </ScrollArea>
      </SidebarContent>
    </aside>
  );
}
