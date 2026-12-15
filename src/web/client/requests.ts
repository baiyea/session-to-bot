import { responses, type Request, type Data } from '../../core/commands';
import type { Cursor } from '../../core/models';
export const historyRequest = (robotId: string, before?: Cursor) => ({
  command: 'channel.message.list' as const,
  data: { robotId, before },
});
export async function login() {
  const token = new URLSearchParams(location.hash.slice(1)).get('bootstrap');
  history.replaceState(null, '', location.pathname);
  const key = 'csrf';
  if (token) {
    const result = await fetch('/api/bootstrap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!result.ok) throw Error('登录口令已过期，请从托盘重新打开');
    sessionStorage.setItem(key, (await result.json()).csrf);
  }
}
export async function call<R extends Request>(r: R): Promise<Data<R['command']>> {
  const response = await fetch('/api/control', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-session-to-bot-csrf': sessionStorage.getItem('csrf') ?? '',
    },
    body: JSON.stringify(r),
  });
  if (!response.ok)
    throw Error(response.status === 401 ? '登录已失效，请从托盘重新打开' : '请求被拒绝');
  const result = responses[r.command].parse(await response.json());
  if (!result.ok) throw Error(result.message);
  return result.data as Data<R['command']>;
}
