import { createHash, randomUUID } from 'node:crypto';
import { createDingTalkChannel, type DingTalkConfig } from '../channels/dingtalk/channel.js';
import { createBridge } from './bridge.js';
import type {
  AgentAdapter,
  BindInput,
  BridgeState,
  BridgeStatus,
  DesktopQueueAdapter,
  SessionBinding,
  SessionKey,
  SessionRef,
  SessionSummary,
  SessionWorkspace,
  WorkspaceBinding,
  WorkspaceSessions,
} from './contracts.js';
import {
  errorResponse,
  type ControlHandler,
  type ControlRequest,
  type ControlResponse,
  type RobotInput,
} from './control-protocol.js';
import type { CredentialStore } from './credentials.js';
import { BindingConflictError, type BridgeStore, type Robot } from './store.js';
import {
  createProvisioning,
  ReceiptStorageError,
  RegistrationConflict,
  RegistrationSessionUnavailable,
  type ProvisioningProvider,
  type RobotReceipt,
} from './provisioning.js';

type RuntimeOptions = {
  store: BridgeStore;
  credentials: CredentialStore;
  agent: AgentAdapter;
  desktopQueue?: DesktopQueueAdapter;
  openWeb(): Promise<URL>;
  channel?: typeof createDingTalkChannel;
  provisioner?: ProvisioningProvider;
};

const okay = (data?: unknown): ControlResponse => ({ ok: true, data });

export function createRuntime({
  store,
  credentials,
  agent,
  desktopQueue,
  openWeb,
  channel = createDingTalkChannel,
  provisioner,
}: RuntimeOptions) {
  const channels = new Map<string, ReturnType<typeof createDingTalkChannel>>();
  const failures = new Set<string>();
  let state: BridgeState = 'stopped';
  let changing = Promise.resolve();
  let workspaceSnapshot:
    { expiresAt: number; sessions: Promise<SessionSummary[] | undefined> } | undefined;
  const provisioning = provisioner && createProvisioning(provisioner, persistProvisionedRobot);
  const bridge = createBridge({
    store,
    desktopQueue,
    canDeliver: robotId => channels.get(robotId)?.connected === true,
    async sendText(robotId, to, text, isCurrent, onSent) {
      const adapter = channels.get(robotId);
      if (!adapter) throw new Error('机器人未连接');
      return adapter.sendText(to, text, isCurrent, onSent);
    },
  });

  function serialize(action: () => Promise<ControlResponse>) {
    const result = changing.then(action);
    changing = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  function status(): BridgeStatus {
    const robots = store.listRobots().map(robot => ({
      ...robot,
      status: (failures.has(robot.id)
        ? 'error'
        : channels.get(robot.id)?.connected
          ? 'connected'
          : state === 'stopped'
            ? 'stopped'
            : 'disconnected') as BridgeStatus['robots'][number]['status'],
    }));
    return {
      state:
        state === 'running' && !robots.some(robot => robot.status === 'connected')
          ? 'error'
          : state,
      pid: process.pid,
      robots,
      lastDelivery: store.lastDelivery(),
    };
  }

  function readWorkspaceSessions() {
    if (workspaceSnapshot && workspaceSnapshot.expiresAt > Date.now())
      return workspaceSnapshot.sessions;
    const snapshot = {
      expiresAt: Infinity,
      sessions: Promise.resolve()
        .then(() => agent.listSessions({ includeActive: true }))
        .catch(() => undefined)
        .finally(() => {
          snapshot.expiresAt = Date.now() + 5_000;
        }),
    };
    workspaceSnapshot = snapshot;
    return snapshot.sessions;
  }

  async function bindableSession(key: SessionKey): Promise<SessionRef | undefined> {
    workspaceSnapshot = undefined;
    const item = (await readWorkspaceSessions())?.find(
      row => row.agent === key.agent && row.sessionId === key.sessionId,
    );
    if (
      !item ||
      item.availability === 'busy' ||
      item.availability === 'unavailable' ||
      bridge.isBusy(key.sessionId)
    )
      return;
    return { agent: item.agent, sessionId: item.sessionId, cwd: item.cwd };
  }

  function workspaceBinding(
    binding: SessionBinding,
    robots: BridgeStatus['robots'],
  ): WorkspaceBinding {
    const robot = robots.find(item => item.id === binding.robotId);
    return {
      id: binding.id,
      robotId: binding.robotId,
      robotName: robot?.name ?? binding.robotId,
      channel: 'dingtalk',
      status: robot?.status ?? 'error',
      executionMode: binding.executionMode,
      executionRevision: binding.executionRevision,
    };
  }

  function availability(
    id: string,
    binding: SessionBinding | undefined,
    listed: SessionSummary | undefined,
    available: boolean,
  ): SessionWorkspace['agentStatus'] {
    if (bridge.isBusy(id)) return 'busy';
    if (!available) return 'unavailable';
    return listed ? (listed.availability ?? 'available') : 'unknown';
  }

  async function listWorkspaceSessions(refresh?: boolean): Promise<WorkspaceSessions> {
    if (refresh) workspaceSnapshot = undefined;
    const available = await readWorkspaceSessions();
    const sessions = new Map((available ?? []).map(session => [session.sessionId, session]));
    const bindings = new Map(
      store.listSessionBindings('codex').map(binding => [binding.session.sessionId, binding]),
    );
    const { robots } = status();
    for (const [id, binding] of bindings) {
      const listed = sessions.get(id);
      sessions.set(id, {
        ...(listed ?? { ...binding.session, title: id }),
        availability: availability(id, binding, listed, !!available),
      });
    }
    return {
      unavailable: !available,
      items: [...sessions.values()].map(session => {
        const binding = bindings.get(session.sessionId);
        return binding ? { ...session, binding: workspaceBinding(binding, robots) } : session;
      }),
    };
  }

  async function getSessionWorkspace(key: SessionKey): Promise<SessionWorkspace> {
    const sessions = await readWorkspaceSessions();
    const binding = store.getSessionBinding(key);
    const listed = sessions?.find(
      session => session.agent === key.agent && session.sessionId === key.sessionId,
    );
    return {
      agentStatus: availability(key.sessionId, binding, listed, !!sessions),
      ...(binding?.executionMode === 'desktop-queue'
        ? { desktopReadiness: await sharedReadiness(binding) }
        : {}),
      binding: binding && workspaceBinding(binding, status().robots),
      channels: [
        { id: 'dingtalk', setup: provisioning ? 'qr' : 'manual' },
        { id: 'feishu', setup: 'unavailable' },
      ],
      provisioning: binding ? undefined : provisioning?.invitation(key),
    };
  }

  function sharedReadiness(binding: SessionBinding) {
    return (
      desktopQueue
        ?.check(binding.session, AbortSignal.timeout(15_000))
        .catch(() => 'unsupported' as const) ?? 'unsupported'
    );
  }

  async function persistProvisionedRobot(id: string, session: SessionRef, receipt: RobotReceipt) {
    const account = createHash('sha256').update(receipt.appKey).digest('hex');
    let bound: SessionBinding | undefined;
    await serialize(async () => {
      const existing = store.robotByAccount(account);
      const robot = existing ?? { id, name: '钉钉扫码机器人 · ' + session.sessionId.slice(-8) };
      const current =
        (existing && store.getRobotBinding(existing.id)) ?? store.getSessionBinding(session);
      if (current) {
        if (
          current.robotId !== robot.id ||
          current.session.agent !== session.agent ||
          current.session.sessionId !== session.sessionId
        ) {
          try {
            if (await credentials.get(id)) await credentials.delete(id);
          } catch {
            throw new ReceiptStorageError();
          }
          throw new RegistrationConflict();
        }
        bound = current;
        return okay();
      }
      try {
        await credentials.set(id, receipt);
      } catch {
        throw new ReceiptStorageError();
      }
      const target = await bindableSession(session);
      if (!target || target.cwd !== session.cwd) throw new RegistrationSessionUnavailable();
      if (robot.id !== id) await credentials.set(robot.id, receipt);
      bound = store.provisionRobot(robot, account, session);
      if (robot.id !== id) {
        await credentials.delete(id).catch(() => {
          console.error('临时扫码凭据清理失败');
        });
      }
      if (state === 'running') {
        await channels.get(robot.id)?.disconnect();
        await connectRobot(robot);
      }
      return okay();
    });
    return bound!;
  }

  async function connectRobot(robot: Robot) {
    try {
      const secret = await credentials.get(robot.id);
      if (!secret) throw new Error('凭证不可用');
      const adapter = channel({ ...secret, robotId: robot.id }, { onConnected: bridge.wake });
      channels.set(robot.id, adapter);
      await adapter.connect(bridge.accept);
      failures.delete(robot.id);
    } catch {
      channels.delete(robot.id);
      failures.add(robot.id);
    }
  }

  async function testRobot(robot: RobotInput) {
    if (robot.id && channels.get(robot.id)?.connected) {
      const saved = await credentials.get(robot.id);
      if (saved?.appKey === robot.appKey && saved.appSecret === robot.appSecret) return okay();
    }
    const config: DingTalkConfig = {
      robotId: robot.id ?? randomUUID(),
      appKey: robot.appKey,
      appSecret: robot.appSecret,
    };
    const adapter = channel(config);
    try {
      await adapter.connect(async () => {
        throw new Error('当前仅测试连接');
      });
      return okay();
    } catch {
      return errorResponse('dingtalk_connect', '钉钉连接失败，请核对应用凭证和 Stream 设置');
    } finally {
      await adapter.disconnect();
    }
  }

  async function saveRobot(input: RobotInput) {
    const current = input.id && store.listRobots().find(robot => robot.id === input.id);
    if (input.id && !current) return errorResponse('not_found', '机器人已不存在');
    const id = current ? current.id : randomUUID();
    const account = createHash('sha256').update(input.appKey).digest('hex');
    if (current && store.robotAccount(id) !== account) {
      return errorResponse(
        'robot_identity_changed',
        '更换钉钉应用请添加新的机器人，已有绑定会保留在原机器人',
      );
    }
    const previous = current ? await credentials.get(id) : null;
    await credentials.set(id, { appKey: input.appKey, appSecret: input.appSecret });
    const robot = { id, name: input.name };
    try {
      if (current) store.updateRobot(robot, account);
      else store.addRobot(robot, account);
    } catch (error) {
      if (previous) await credentials.set(id, previous);
      else await credentials.delete(id);
      if ((error as { errcode?: number }).errcode === 2067)
        return errorResponse('duplicate_robot', '此钉钉应用已经添加');
      throw error;
    }
    if (state === 'running') {
      await channels.get(id)?.disconnect();
      await connectRobot(robot);
      bridge.start();
    }
    return okay(robot);
  }

  function bind(input: BindInput) {
    return serialize(async () => {
      if (!store.robotAccount(input.robotId))
        return errorResponse('not_found', '请先添加钉钉机器人');
      const session = await bindableSession(input.session);
      if (!session) {
        return errorResponse('not_found', '会话当前无法续接，请刷新列表后选择空闲会话');
      }
      if (input.expectedCwd !== undefined && input.expectedCwd !== session.cwd) {
        return errorResponse('session_changed', '项目目录已变更，请刷新会话后重新核对');
      }
      const reserved = store.pendingRegistrationId(session);
      if (provisioning?.hasWork(session) || (reserved && (await credentials.get(reserved)))) {
        return errorResponse('provisioning_pending', '该会话正在扫码接入，请先取消扫码或完成保存');
      }
      try {
        return okay(store.bindSession(input.robotId, session));
      } catch (error) {
        if (error instanceof BindingConflictError)
          return errorResponse('binding_conflict', error.message);
        throw error;
      }
    });
  }

  async function stop() {
    state = 'stopping';
    await bridge.stop();
    await Promise.allSettled([...channels.values()].map(adapter => adapter.disconnect()));
    channels.clear();
    failures.clear();
    state = 'stopped';
    return okay(status());
  }

  const handle: ControlHandler = async request => {
    switch (request.command) {
      case 'status':
        return okay(status());
      case 'listRobots':
        return okay(status().robots);
      case 'listChats':
        return okay(store.listChats());
      case 'listBindings':
        return okay(store.listSessionBindings('codex'));
      case 'listSessions':
        return agent
          .listSessions()
          .then(okay, () =>
            errorResponse(
              'codex_unavailable',
              '无法列出 Codex 会话，请启动 ChatGPT Desktop 并打开 Codex 会话',
            ),
          );
      case 'listWorkspaceSessions':
        return okay(
          request.agent === 'codex'
            ? await listWorkspaceSessions(request.refresh)
            : { unavailable: true, items: [] },
        );
      case 'getSessionWorkspace':
        return okay(await getSessionWorkspace(request.key));
      case 'startProvisioning': {
        if (!provisioning) return errorResponse('unavailable', '钉钉扫码接入不可用');
        return serialize(async () => {
          if (store.getSessionBinding(request.key))
            return errorResponse('binding_conflict', '该会话已有绑定');
          const session = await bindableSession(request.key);
          if (!session) return errorResponse('not_found', '该会话当前不可用，请刷新列表后重试');
          try {
            const id = store.reserveRegistration(request.key);
            const retained = await credentials.get(id);
            return okay(await provisioning.start(session, id, retained ?? undefined));
          } catch {
            return errorResponse(
              'provisioning_unavailable',
              '无法启动钉钉扫码，请检查网络与本机数据目录后重试',
            );
          }
        });
      }
      case 'provisioningStatus':
      case 'cancelProvisioning': {
        const attempt =
          request.command === 'provisioningStatus'
            ? provisioning?.status(request.id)
            : provisioning?.cancel(request.id);
        return okay(attempt ?? { state: 'expired' });
      }
      case 'listRobotMessages': {
        const binding = store.getSessionBinding(request.key);
        return okay(
          binding
            ? { bindingId: binding.id, ...store.listRobotMessages(binding.id, request.before) }
            : { items: [] },
        );
      }
      case 'bind':
        return bind(request.binding);
      case 'unbind':
        return serialize(async () => {
          if (!store.unbindSession(request.robotId, request.bindingId)) {
            return errorResponse('binding_changed', '机器人绑定已变更，请核对当前绑定后重试。');
          }
          bridge.wake();
          if (state === 'stopped') await bridge.withdrawRevoked();
          return okay();
        });
      case 'testRobot':
        return serialize(() => testRobot(request.robot));
      case 'saveRobot':
        return serialize(() => saveRobot(request.robot));
      case 'start':
        return serialize(async () => {
          const robots = store.listRobots();
          if (!robots.length)
            return errorResponse('not_configured', '请先在管理后台添加钉钉机器人');
          state = 'starting';
          for (const robot of robots) if (!channels.has(robot.id)) await connectRobot(robot);
          state = 'running';
          bridge.start();
          return okay(status());
        });
      case 'stop':
      case 'shutdown':
        return serialize(stop);
      case 'openWeb': {
        try {
          return okay({ url: (await openWeb()).href });
        } catch {
          return errorResponse('web_unavailable', '管理后台启动失败，请检查安装包与本机端口');
        }
      }
    }
  };
  return {
    handle,
    async stop() {
      await provisioning?.close();
      return serialize(stop);
    },
  };
}
