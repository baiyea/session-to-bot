import { randomUUID } from 'node:crypto';
import type { AuthResult, Channel, ChannelConnection } from '../ports.js';
import type { Binding, InboundMessage, StoredRobot } from '../models.js';
import type { Data } from '../commands.js';
import type { Store } from './storage/config.js';
import { ManagementError } from './bind.js';
export type Source = {
  binding: Binding;
  channelId: string;
  connection: ChannelConnection;
  current: () => boolean;
};
type Setup = { platform: string; robotId?: string; input?: unknown };
export function robots(
  store: Store,
  channels: Map<string, Channel>,
  receive: (source: Source, event: InboundMessage) => void,
) {
  let running = false,
    work = Promise.resolve();
  const live = new Map<string, Source & { signature: string }>();
  const errors = new Set<string>();
  const pending = new Map<string, { platform: string; robotId?: string; expires: number }>();
  function find(id: string) {
    const robot = store.readConfig().robots.find(r => r.id === id);
    if (!robot) throw new ManagementError('robot_missing', '找不到机器人');
    return robot;
  }
  function channel(id: string) {
    const port = channels.get(id);
    if (!port) throw new ManagementError('channel_missing', '该渠道未启用');
    return port;
  }
  function show(id: string): Data<'channel.robot.show'> {
    const { name, channelId } = find(id);
    const source = live.get(id);
    return {
      name,
      channelId,
      id,
      status:
        errors.has(id) || source?.connection.failed?.()
          ? 'error'
          : !source
            ? 'stopped'
            : source.connection.isConnected()
              ? 'connected'
              : 'disconnected',
    };
  }
  const signature = (robot: StoredRobot, binding: Binding) =>
    JSON.stringify([binding.id, robot.credentials]);
  function valid(id: string, key: string) {
    if (!running) return false;
    const c = store.readConfig(),
      b = c.bindings.find(b => b.robotId === id),
      r = c.robots.find(r => r.id === id);
    return !!(b && r && signature(r, b) === key);
  }
  async function reconcile() {
    errors.clear();
    for (const [id, s] of live) {
      if (s.current() && !s.connection.failed?.()) continue;
      live.delete(id);
      await s.connection.disconnect().catch(() => {});
    }
    if (!running) return;
    const c = store.readConfig();
    await Promise.all(
      c.bindings.map(async binding => {
        const id = binding.robotId;
        if (live.has(id)) return;
        const robot = c.robots.find(r => r.id === id)!;
        const key = signature(robot, binding);
        const current = () => live.get(id) === source && valid(id, key);
        let source: Source & { signature: string };
        try {
          const connection = channel(robot.channelId).create(
            robot,
            event => {
              if (!current() || event.chat.robotId !== id) return;
              const generation = source.connection.generation?.();
              receive(
                {
                  ...source,
                  current: () =>
                    source.current() && source.connection.generation?.() === generation,
                },
                event,
              );
            },
            {
              read: () => store.readConfig().channelState[id],
              save: async value => {
                await store.updateConfig(draft => {
                  if (current()) draft.channelState[id] = value;
                });
              },
            },
          );
          source = { connection, current, binding, channelId: robot.channelId, signature: key };
          live.set(id, source);
          await connection.connect();
        } catch {
          errors.add(id);
          const failed = live.get(id);
          live.delete(id);
          await failed?.connection.disconnect().catch(() => {});
        }
      }),
    );
  }
  function sync() {
    return (work = work.then(reconcile, reconcile));
  }
  async function setRunning(value: boolean) {
    running = value;
    if (!running) for (const s of live.values()) s.current = () => false;
    await sync();
  }
  async function finish(
    { platform, robotId }: Setup,
    result: AuthResult,
  ): Promise<Data<'channel.robot.add'>> {
    if (result.state === 'waiting' || result.state === 'pin_required') {
      pending.set(result.id, { platform, robotId, expires: result.expiresAt });
      return result;
    }
    if (result.state !== 'success') return result;
    const id = robotId ?? randomUUID();
    await store.updateConfig(c => {
      const old = c.robots.find(r => r.id === id);
      const robot = { ...result.robot, id, channelId: platform };
      if (robotId && (!old || old.channelId !== platform || old.account !== robot.account))
        throw new ManagementError('account_changed', '更新必须使用原平台和原账户');
      if (
        c.robots.some(r => r.id !== id && r.channelId === platform && r.account === robot.account)
      )
        throw new ManagementError('duplicate', '机器人已添加');
      if (old) Object.assign(old, robot);
      else c.robots.push(robot);
    });
    await sync();
    return { state: 'success', robot: show(id) };
  }
  async function setup(request: Setup) {
    const { platform, robotId, input } = request;
    if (robotId && find(robotId).channelId !== platform)
      throw new ManagementError('account_changed', '不能更换平台');
    const port = channel(platform);
    const fields = port.schema.safeParse(input ?? {});
    if (!fields.success) throw new ManagementError('invalid_input', '接入字段不完整或格式错误');
    for (const [id, p] of pending) if (p.expires <= Date.now()) pending.delete(id);
    return finish(request, await port.auth.start(fields.data));
  }
  async function step(id: string, pin?: string) {
    const p = pending.get(id);
    if (!p) throw new ManagementError('expired', '授权已结束');
    const auth = channel(p.platform).auth;
    const result = await (pin === undefined ? auth.status?.(id) : auth.submitPin?.(id, pin));
    if (!result || pending.get(id) !== p) throw new ManagementError('expired', '授权已结束');
    pending.delete(id);
    return finish(p, result);
  }
  async function cancel(id: string) {
    const p = pending.get(id);
    pending.delete(id);
    if (p) await channel(p.platform).auth.cancel?.(id);
  }
  async function remove(id: string) {
    await store.updateConfig(c => {
      c.robots = c.robots.filter(r => r.id !== id);
      c.bindings = c.bindings.filter(b => b.robotId !== id);
      delete c.channelState[id];
    });
    await sync();
  }
  return {
    setup,
    step,
    cancel,
    show,
    remove,
    sync,
    setRunning,
    authorizing: () => Array.from(pending.values()).some(p => p.expires > Date.now()),
    running: () => running,
    list: () => store.readConfig().robots.map(r => show(r.id)),
    test: async (id: string) => {
      const r = find(id);
      await channel(r.channelId).test(r);
    },
  };
}
