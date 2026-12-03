import type { SessionSummary, WorkspaceSession } from '../../core/contracts.ts'
import { DirectoryRow, duplicates } from './workspace-ui'
import { Icon } from './icons'

export function sessionTitle(item: SessionSummary) {
  return item.title.trim() || item.sessionId
}

function projectLabels(paths: string[]) {
  const candidates = new Map([...new Set(paths)].map(path => {
    const parts = path.split(/[\\/]/).filter(Boolean)
    return [path, parts.map((_, index) => parts.slice(-1 - index).join('/'))] as const
  }))
  const ambiguous = duplicates([...candidates.values()].flat())
  return new Map([...candidates].map(([path, names]) =>
    [path, names.find(name => !ambiguous.has(name)) || path || '无项目目录']))
}

export function SessionList({ sessions, query, selected, owners, select }: {
  sessions: WorkspaceSession[]
  query: string
  selected: string
  owners: Map<string, string>
  select(id: string): void
}) {
  const groups = new Map<string, WorkspaceSession[]>()
  const labels = projectLabels(sessions.map(item => item.cwd))
  const repeated = duplicates(sessions.map(sessionTitle))
  for (const item of sessions) {
    if (![sessionTitle(item), item.sessionId, item.cwd].some(value => value.toLowerCase().includes(query))) continue
    if (!groups.has(item.cwd)) groups.set(item.cwd, [])
    groups.get(item.cwd)!.push(item)
  }
  if (!groups.size) return <p className="empty">{query ? '没有匹配的会话' : '暂无可选会话'}</p>
  return [...groups].map(([path, items]) => <section key={path}>
    <h3 className="group muted" title={path}><Icon name="folder" /><span className="truncate">{labels.get(path)}</span></h3>
    {items.map(item => <DirectoryRow key={item.sessionId} id={item.sessionId} name={sessionTitle(item)}
      duplicate={repeated.has(sessionTitle(item))} current={selected === item.sessionId}
      boundTo={owners.get(item.sessionId)} select={select} />)}
  </section>)
}
