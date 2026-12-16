import { responses, type Request, type Data } from '../../core/commands';
import type { Cursor } from '../../core/models';
export const historyRequest = (
  robotId: string,
  bindingId?: string,
  before?: Cursor,
  limit?: number,
) => ({
  command: 'channel.message.list' as const,
  data: { robotId, bindingId, before, limit },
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
  function unavailable(): never {
    throw Object.assign(Error('未能确认本机后台的响应，请刷新后核对。'), { code: 'network_error' });
  }
  const response = await fetch('/api/control', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-session-to-bot-csrf': sessionStorage.getItem('csrf') ?? '',
    },
    body: JSON.stringify(r),
  }).catch(unavailable);
  if (response.status >= 500) unavailable();
  if (!response.ok)
    throw Error(response.status === 401 ? '登录已失效，请从托盘重新打开' : '请求被拒绝');
  const parsed = responses[r.command].safeParse(await response.json().catch(unavailable));
  if (!parsed.success) unavailable();
  const result = parsed.data;
  if (!result.ok) throw Object.assign(Error(result.message), { code: result.code });
  return result.data as Data<R['command']>;
}
