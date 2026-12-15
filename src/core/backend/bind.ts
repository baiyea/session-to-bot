import { randomUUID } from 'node:crypto';
import type { Agent, Channel } from '../ports.js';
import type { Binding } from '../models.js';
import type { Config, Store } from './storage/config.js';
export class ManagementError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export function bindings(
  store: Store,
  channels: Map<string, Channel>,
  agents: Map<string, Agent>,
  sync: () => Promise<void>,
) {
  function check(c: Config, id: string) {
    const robot = c.robots.find(r => r.id === id);
    if (!robot || !channels.has(robot.channelId))
      throw new ManagementError('unavailable', '机器人不存在或渠道未启用');
  }
  async function bind({ robotId, agent, sessionId }: Omit<Binding, 'id'>) {
    check(store.readConfig(), robotId);
    const port = agents.get(agent);
    if (!port) throw new ManagementError('agent_missing', '未注册的 Agent');
    try {
      if ((await port.getSession(sessionId)).id !== sessionId) throw Error();
    } catch (e) {
      if ((e as { code?: string })?.code === 'session_missing')
        throw new ManagementError('session_missing', '原会话不存在');
      throw new ManagementError('query_failed', '查询原会话失败');
    }
    const result = await store.updateConfig(c => {
      check(c, robotId);
      const existing = c.bindings.find(
        b => b.robotId === robotId || (b.agent === agent && b.sessionId === sessionId),
      );
      if (existing) {
        if (
          existing.robotId === robotId &&
          existing.agent === agent &&
          existing.sessionId === sessionId
        )
          return existing;
        throw new ManagementError('binding_conflict', '机器人或会话已有其他绑定，请先解绑');
      }
      const binding = { id: randomUUID(), robotId, agent, sessionId };
      c.bindings.push(binding);
      return binding;
    });
    await sync();
    return result;
  }
  async function unbind({ robotId, bindingId }: { robotId: string; bindingId?: string }) {
    await store.updateConfig(c => {
      const found = c.bindings.find(b => b.robotId === robotId);
      if (!found || (bindingId && found.id !== bindingId))
        throw new ManagementError('binding_changed', '绑定已经变化');
      c.bindings = c.bindings.filter(b => b.robotId !== robotId);
    });
    await sync();
  }
  return { bind, unbind };
}
