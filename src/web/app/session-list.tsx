import type { SessionSummary, WorkspaceSession } from '../../core/contracts.ts'
import { Icon } from './icons'

export function sessionTitle(item: SessionSummary) {
  return item.title.trim() || item.sessionId
}

function project(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path || '无项目目录'
}

export function SessionList({ sessions, query, selected, owners, select }: {
  sessions: WorkspaceSession[]
  query: string
  selected: string
  owners: Map<string, string>
  select(id: string): void
}) {
  const groups = new Map<string, WorkspaceSession[]>()
  const paths = new Map<string, string>()
  const duplicates = new Set<string>()
  for (const item of sessions) {
    const name = project(item.cwd)
    if (paths.has(name) && paths.get(name) !== item.cwd) duplicates.add(name)
    paths.set(name, item.cwd)
    if (![sessionTitle(item), item.sessionId, item.cwd].some(value => value.toLowerCase().includes(query))) continue
    if (!groups.has(item.cwd)) groups.set(item.cwd, [])
    groups.get(item.cwd)!.push(item)
  }
  if (!groups.size) return <p className="empty">{query ? '没有匹配的会话' : '暂无可选会话'}</p>
  return [...groups].map(([path, items]) => <section key={path}>
    <h3 className="group muted" title={path}><Icon name="folder" />{duplicates.has(project(path)) ? path : project(path)}</h3>
    {items.map(item => {
      const owner = owners.get(item.sessionId)
      const label = sessionTitle(item) + (owner ? '，已绑定 ' + owner : '，未绑定')
      return <button key={item.sessionId} className="item" aria-label={label} title={label}
        aria-current={selected === item.sessionId} onClick={() => select(item.sessionId)}>
        <span className="truncate">{sessionTitle(item)}</span>{owner && <Icon name="link-2" />}
      </button>
    })}
  </section>)
}
