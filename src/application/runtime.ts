import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ChannelPort, AgentPort, Repository, CredentialVault, Robot } from '../core/ports.js';
import type { WorkspacePlatform } from '../core/models.js';
import { workerKey, BindingConflictError } from '../lib/identity.js';
import { createDispatcher } from './dispatcher.js';
import type {
  BindInput,
  BridgeState,
  BridgeStatus,
  SessionBinding,
  SessionKey,
  SessionRef,
  SessionSummary,
  SessionWorkspace,
  WorkspaceBinding,
  WorkspaceSessions,
} from '../core/models.js';
import type { RuntimeRequest, ControlResponse, RobotInput } from '../core/commands.js';
const errorResponse = (code: string, message: string): ControlResponse => ({
  ok: false,
  code,
  message,
});
import {
  createProvisioning,
  CredentialChange,
  ReceiptStorageError,
  RegistrationConflict,
  RegistrationIdentityChanged,
  RegistrationSessionUnavailable,
  type RobotReceipt,
} from './provisioning.js';

type RuntimeOptions = {
  store: Repository;
  credentials: CredentialVault;
  agents: ReadonlyMap<string, AgentPort>;
  providers: ReadonlyMap<string, ChannelPort>;
  defaultAgent: string;
  defaultChannel: string;
  openWeb(): Promise<URL>;
};
const okay = (data?: unknown): ControlResponse => ({ ok: true, data });
export function createRuntime({
  store,
  credentials,
  agents,
  providers,
  defaultAgent,
  defaultChannel,
  openWeb,
}: RuntimeOptions) {
  const channels = new Map<string, ReturnType<ChannelPort['connection']>>();
  const provider = (id: string) => {
    const port = providers.get(id);
    if (!port) throw new Error('通道未注册');
    return port;
  };
  const mode = (session: SessionRef) => agents.get(session.agent)!.mode;
  const failures = new Set<string>();
  let maintenance = false;
  let upgradePaused = false;
  let state: BridgeState = 'stopped';
  let changing = Promise.resolve();
  const snapshots = new Map<
    WorkspacePlatform,
    { expiresAt: number; sessions: Promise<SessionSummary[] | undefined> }
  >();
  const managers = new Map<string, ReturnType<typeof createProvisioning>>();
  for (const port of providers.values())
    if (port.provisioner)
      managers.set(
        port.id,
        createProvisioning(
          port.provisioner,
          (...args) => persistProvisionedRobot(port, ...args),
          port.publicId,
          port.qrOnly,
        ),
      );
  const manager = (id: string) => [...managers.values()].find(p => p.status(id));
  const bridge = createDispatcher({
    store,
    agents,
    canDeliver: robotId => channels.get(robotId)?.connected === true,
    async sendText(robotId, to, text, isCurrent, onSent) {
      const adapter = channels.get(robotId);
      if (!adapter) throw new Error('机器人未连接');
      return adapter.sendText(to, text, isCurrent, onSent);
    },
  });

  function serialize<T>(action: () => Promise<T>) {
    const result = changing.then(action);
    changing = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  const names = new AbortController();
  const lookingUp = new Set<string>();
  const nameErrors = new Map<string, string>();

  async function fillName(robot: Robot) {
    const port = providers.get(robot.channelId);
    if (upgradePaused || !port?.lookup || !port.needsName(robot.name) || lookingUp.has(robot.id))
      return;
    lookingUp.add(robot.id);
    nameErrors.delete(robot.id);
    try {
      const secret = await credentials.get(robot.id);
      if (names.signal.aborted || upgradePaused) return;
      if (!secret || store.robotByAccount(port.account(secret), port.id)?.id !== robot.id) {
        nameErrors.set(robot.id, '应用凭据与机器人不匹配');
        return;
      }
      const name = await port.lookup(secret, names.signal);
      if (names.signal.aborted || upgradePaused) return;
      if (!name) throw new Error();
      const current = store.robotByAccount(port.account(secret), port.id);
      if (current?.id === robot.id && current.name === robot.name)
        store.updateRobot({ ...robot, name }, port.account(secret));
    } catch (error) {
      if (!names.signal.aborted) nameErrors.set(robot.id, port.publicError(error));
    } finally {
      lookingUp.delete(robot.id);
    }
  }

  for (const robot of store.listRobots()) void fillName(robot);

  const supportedChannels: NonNullable<BridgeStatus['channels']> = [...providers.values()].map(
    p => ({
      id: p.id,
      setup: p.provisioner ? 'qr' : 'manual',
    }),
  );
  function status(): BridgeStatus {
    const robots = store.listRobots().map(robot => ({
      ...robot,
      name: providers.get(robot.channelId)?.needsName(robot.name)
        ? provider(robot.channelId).pendingName
        : robot.name,
      ...(providers.get(robot.channelId)?.needsName(robot.name) && nameErrors.has(robot.id)
        ? { nameError: nameErrors.get(robot.id) }
        : {}),
      status: (failures.has(robot.id)
        ? 'error'
        : channels.get(robot.id)?.connected
          ? 'connected'
          : state === 'stopped' || !providers.has(robot.channelId)
            ? 'stopped'
            : 'disconnected') as BridgeStatus['robots'][number]['status'],
    }));
    return {
      state:
        state === 'running' &&
        robots.some(robot => providers.has(robot.channelId)) &&
        !robots.some(robot => robot.status === 'connected')
          ? 'error'
          : state,
      pid: process.pid,
      channels: supportedChannels,
      robots,
      lastDelivery: store.lastDelivery(),
    };
  }

  function readWorkspaceSessions(platform: WorkspacePlatform) {
    const workspaceSnapshot = snapshots.get(platform);
    if (workspaceSnapshot && workspaceSnapshot.expiresAt > Date.now())
      return workspaceSnapshot.sessions;
    const snapshot = {
      expiresAt: Infinity,
      sessions: Promise.resolve()
        .then(() =>
          agents
            .get(platform)
            ?.listSessions({ includeActive: true })
            .then(items => items.filter(item => item.agent === platform)),
        )
        .catch(() => undefined)
        .finally(() => {
          snapshot.expiresAt = Date.now() + 5_000;
        }),
    };
    snapshots.set(platform, snapshot);
    return snapshot.sessions;
  }

  async function bindableSession(key: SessionKey): Promise<SessionRef | undefined> {
    snapshots.delete(key.agent);
    const item = (await readWorkspaceSessions(key.agent))?.find(
      row => row.agent === key.agent && row.sessionId === key.sessionId,
    );
    if (
      !item ||
      item.availability === 'busy' ||
      item.availability === 'unavailable' ||
      bridge.isBusy(workerKey(key))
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
      channel: robot?.channelId ?? '',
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
    if (
      !available ||
      (binding &&
        (agents.get(binding.session.agent)?.mode !== binding.executionMode ||
          (listed && listed.cwd !== binding.session.cwd)))
    )
      return 'unavailable';
    return listed ? (listed.availability ?? 'available') : 'unknown';
  }

  async function listWorkspaceSessions(
    platform: WorkspacePlatform,
    refresh?: boolean,
  ): Promise<WorkspaceSessions> {
    if (refresh) snapshots.delete(platform);
    const available = await readWorkspaceSessions(platform);
    const sessions = new Map((available ?? []).map(session => [session.sessionId, session]));
    const bindings = new Map(
      store.listSessionBindings(platform).map(binding => [binding.session.sessionId, binding]),
    );
    const { robots } = status();
    for (const [id, binding] of bindings) {
      const listed = sessions.get(id);
      sessions.set(id, {
        ...(listed ?? { ...binding.session, title: id }),
        availability: availability(workerKey(binding.session), binding, listed, !!available),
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

  async function pendingInvitation(key: SessionKey, listed?: SessionRef) {
    for (const [channelId, p] of managers) {
      const invitation = p.invitation(key);
      if (invitation) return { ...invitation, channelId };
    }
    if (!listed || !store.pendingRegistrationId(key)) return;
    return serialize(async () => {
      const id = store.pendingRegistrationId(key);
      if (!id) return;
      const registration = store.registrationChannel(id);
      const p = registration && managers.get(registration.channelId);
      if (!p || !registration) return;
      const current = p.invitation(key);
      if (current) return { ...current, channelId: registration.channelId };
      const retained = await credentials.get(id);
      if (!retained) return;
      const invitation = await p.start(
        listed,
        id,
        retained,
        store.registrationCwd(id),
        registration.newOnly,
      );
      return { ...invitation, channelId: registration.channelId };
    });
  }

  async function getSessionWorkspace(key: SessionKey): Promise<SessionWorkspace> {
    const sessions = await readWorkspaceSessions(key.agent);
    const binding = store.getSessionBinding(key);
    const listed = sessions?.find(
      session => session.agent === key.agent && session.sessionId === key.sessionId,
    );
    return {
      agentStatus: availability(workerKey(key), binding, listed, !!sessions),
      readiness:
        binding && agents.get(key.agent)?.mode === binding.executionMode
          ? await agents
              .get(key.agent)
              ?.inspect?.(binding.session, AbortSignal.timeout(15000))
              .catch(() => 'unsupported')
          : undefined,
      binding: binding && workspaceBinding(binding, status().robots),
      channels: supportedChannels,
      provisioning: binding ? undefined : await pendingInvitation(key, listed),
    };
  }
  async function persistProvisionedRobot(
    port: ChannelPort,
    id: string,
    session: SessionRef | null,
    receipt: RobotReceipt,
    confirmedPrevious?: string,
    newOnly = false,
    expectedRobotId?: string,
  ) {
    receipt = port.validate(receipt);
    const account = port.account(receipt);
    const result = await serialize(async () => {
      const existing = store.robotByAccount(account, port.id);
      if (expectedRobotId && existing?.id !== expectedRobotId)
        throw new RegistrationIdentityChanged();
      if (newOnly && existing) {
        if (session && store.pendingRegistrationId(session) === id && !store.robotAccount(id)) {
          await credentials.delete(id);
          store.releaseRegistration(id);
        }
        throw new RegistrationConflict();
      }
      const robot = existing ?? { id, name: port.pendingName, channelId: port.id };
      if (session) {
        if (store.getSessionBinding(session) || (existing && store.getRobotBinding(existing.id))) {
          if (store.pendingRegistrationId(session) === id) await credentials.delete(id);
          throw new RegistrationConflict();
        }
        // Stage only under the reserved ID, never over an existing robot's working secret.
        if (store.pendingRegistrationId(session) !== id) throw new RegistrationConflict();
        await credentials.set(id, receipt).catch(() => {
          throw new ReceiptStorageError();
        });
        const target = await bindableSession(session);
        if (!target || target.cwd !== session.cwd) throw new RegistrationSessionUnavailable();
      }

      const previous = existing ? await credentials.get(robot.id) : null;
      const changed = JSON.stringify(previous) !== JSON.stringify(receipt);
      if (previous && changed) {
        const fingerprint = createHash('sha256')
          .update(JSON.stringify([robot.id, previous]))
          .digest('hex');
        if (fingerprint !== confirmedPrevious) throw new CredentialChange(robot.name, fingerprint);
      }
      if (!session) {
        if (!changed) {
          if (port.qrOnly && state === 'running' && !channels.has(robot.id))
            await connectRobot(robot);
          return robot.id;
        }
        const saved = await saveRobot({
          fields: receipt,
          channelId: port.id,
          id: existing?.id,
          name: robot.name,
        });
        if (!saved.ok) throw new ReceiptStorageError();
        return (saved.data as Robot).id;
      }

      const bound = store.provisionRobot(robot, account, session, mode(session), receipt);
      if (robot.id !== id) {
        await credentials.delete(id).catch(() => {
          console.error('临时扫码凭据清理失败');
        });
      }
      if (state === 'running' && (changed || !channels.has(robot.id))) {
        await channels.get(robot.id)?.disconnect();
        await connectRobot(robot);
      }
      return bound;
    });
    const saved = store.robotByAccount(account, port.id);
    if (saved) void fillName(saved);
    return result;
  }

  async function connectRobot(robot: Robot) {
    try {
      const secret = await credentials.get(robot.id);
      if (!secret) throw new Error('凭证不可用');
      const port = provider(robot.channelId);
      if (port.account(secret) !== store.robotAccount(robot.id)) throw new Error('凭据身份不匹配');
      const adapter = port.connection(robot.id, secret, bridge.wake, () => {
        if (channels.get(robot.id) === adapter) {
          channels.delete(robot.id);
          failures.add(robot.id);
        }
      });
      channels.set(robot.id, adapter);
      failures.delete(robot.id);
      await adapter.connect(async message => {
        if (channels.get(robot.id) !== adapter || message.chat.robotId !== robot.id)
          throw new Error('消息来源不匹配');
        await bridge.accept(message);
      });
    } catch {
      channels.delete(robot.id);
      failures.add(robot.id);
    }
  }

  async function testRobot(robot: RobotInput) {
    const port = provider(robot.channelId ?? defaultChannel);
    const secret = port.validate(robot.fields ?? robot);
    const existing = store.robotByAccount(port.account(secret), port.id);
    if (robot.id && existing?.id !== robot.id)
      return errorResponse('robot_identity_changed', '更换应用请添加新的机器人');
    if (existing && channels.has(existing.id)) {
      if (
        channels.get(existing.id)?.connected &&
        JSON.stringify(await credentials.get(existing.id)) === JSON.stringify(secret)
      )
        return okay();
      return errorResponse('channel_in_use', '此应用正在连接，测试其他凭据前请先停止桥接');
    }
    const adapter = port.connection(robot.id ?? randomUUID(), secret);
    try {
      await adapter.connect(async () => {
        throw new Error('当前仅测试连接');
      });
      return okay();
    } catch {
      return errorResponse('channel_connect', '连接失败，请核对应用凭据和通道设置');
    } finally {
      await adapter.disconnect();
    }
  }

  async function saveRobot(input: RobotInput, session?: SessionRef) {
    if (session) {
      if (input.id || store.getSessionBinding(session))
        return errorResponse('binding_conflict', '该会话已有绑定或机器人已存在');
      const target = await bindableSession(session);
      if (!target || target.cwd !== session.cwd)
        return errorResponse('session_changed', '会话不可用或项目目录已变更，请重新核对');
      const pending = await registrationPending(session);
      if (pending) return pending;
    }
    const current = input.id && store.listRobots().find(robot => robot.id === input.id);
    if (input.id && !current) return errorResponse('not_found', '机器人已不存在');
    const id = current ? current.id : randomUUID();
    const port = provider(input.channelId ?? defaultChannel);
    const secret = port.validate(input.fields ?? input);
    const account = port.account(secret);
    if (current && (current.channelId !== port.id || store.robotAccount(id) !== account)) {
      return errorResponse(
        'robot_identity_changed',
        '更换应用请添加新的机器人，已有绑定会保留在原机器人',
      );
    }
    const robot = { id, name: input.name, channelId: port.id };
    try {
      if (current) store.updateRobot(robot, account, secret);
      else if (session) store.provisionRobot(robot, account, session, mode(session), secret);
      else store.addRobot(robot, account, secret);
    } catch (error) {
      if ((error as { errcode?: number }).errcode === 2067)
        return errorResponse('duplicate_robot', '此应用已经添加');
      throw error;
    }
    if (state === 'running') {
      await channels.get(id)?.disconnect();
      await connectRobot(robot);
      bridge.start();
    }
    return okay(robot);
  }

  async function registrationPending(session: SessionKey) {
    const reserved = store.pendingRegistrationId(session);
    if (
      ![...managers.values()].some(p => p.hasWork(session)) &&
      !(reserved && (await credentials.get(reserved)))
    )
      return;
    const channel = reserved && store.registrationChannel(reserved)?.channelId;
    return errorResponse(
      'provisioning_pending',
      channel && !managers.has(channel)
        ? `该会话有待保存的授权。请恢复 ${channel} 通道配置，重启后台后在该会话完成保存或放弃本次授权。`
        : '该会话正在扫码接入，请先取消扫码或处理待保存的授权',
    );
  }

  function bind(input: BindInput) {
    return serialize(async () => {
      if (!store.robotAccount(input.robotId)) return errorResponse('not_found', '请先添加机器人');
      if (!store.listRobots().some(r => r.id === input.robotId && providers.has(r.channelId)))
        return errorResponse('unavailable', '该机器人的通道未启用');
      const session = await bindableSession(input.session);
      if (!session) {
        return errorResponse('not_found', '会话当前无法续接，请刷新列表后选择空闲会话');
      }
      if (input.expectedCwd !== undefined && input.expectedCwd !== session.cwd) {
        return errorResponse('session_changed', '项目目录已变更，请刷新会话后重新核对');
      }
      const pending = await registrationPending(session);
      if (pending) return pending;
      try {
        return okay(store.bindSession(input.robotId, session, mode(session)));
      } catch (error) {
        if (error instanceof BindingConflictError)
          return errorResponse('binding_conflict', error.message);
        throw error;
      }
    });
  }

  async function disconnect() {
    await Promise.allSettled([...channels.values()].map(adapter => adapter.disconnect()));
    channels.clear();
    failures.clear();
    state = 'stopped';
    return okay(status());
  }

  async function stop() {
    state = 'stopping';
    await bridge.stop();
    return disconnect();
  }

  const isRunning = () => state === 'running' || state === 'starting';

  function resumeUpgrade() {
    upgradePaused = false;
    bridge.resume();
  }

  const handle = async (request: RuntimeRequest): Promise<ControlResponse> => {
    if (upgradePaused && request.command !== 'status')
      return errorResponse('maintenance', '后台维护中');
    if (
      maintenance &&
      !['status', 'quiesce', 'stop', 'shutdown', 'listBindings', 'listRobots'].includes(
        request.command,
      )
    )
      return errorResponse('maintenance', '后台维护中');
    const agentId =
      'key' in request ? request.key?.agent : 'agent' in request ? request.agent : undefined;
    if (agentId && !agents.has(agentId)) return errorResponse('unknown_agent', 'Agent 未注册');
    if ('robot' in request && !providers.has(request.robot.channelId ?? defaultChannel))
      return errorResponse('unknown_channel', '通道未注册');
    switch (request.command) {
      case 'status':
        return okay(status());
      case 'listRobots':
        return okay(status().robots);
      case 'listChats':
        return okay(store.listChats());
      case 'listBindings':
        return okay(store.listSessionBindings());
      case 'capabilities':
        return okay({
          agents: [...agents.values()].map(({ id, name, mode }) => ({ id, name, mode })),
          channels: [...providers.values()].map(({ id, name }) => ({ id, name })),
        });
      case 'quiesce':
        maintenance = true;
        await Promise.all([...managers.values()].map(m => m.close()));
        return serialize(async () => {
          await bridge.quiesce();
          return okay();
        });
      case 'listSessions':
        return agents
          .get(defaultAgent)!
          .listSessions()
          .then(okay, () => errorResponse('agent_unavailable', '无法列出会话'));
      case 'listWorkspaceSessions':
        return okay(await listWorkspaceSessions(request.agent, request.refresh));
      case 'retryRobotName': {
        const robot = store.listRobots().find(item => item.id === request.robotId);
        if (!robot) return errorResponse('not_found', '机器人已不存在');
        void fillName(robot);
        return okay();
      }
      case 'getRobotAppId':
        if (!store.robotAccount(request.robotId))
          return errorResponse('not_found', '机器人已不存在');
        {
          const robot = store.listRobots().find(r => r.id === request.robotId)!;
          if (!providers.has(robot.channelId)) return okay(null);
          const secret = await credentials.get(robot.id);
          return okay(secret && provider(robot.channelId).publicId(secret));
        }
      case 'getSessionWorkspace':
        return okay(await getSessionWorkspace(request.key));
      case 'startProvisioning': {
        const provisioning = managers.get(request.channel);
        if (!provisioning) return errorResponse('unavailable', '扫码接入不可用');
        return serialize(async () => {
          if (
            request.robotId !== undefined &&
            (request.key ||
              request.newOnly ||
              !store
                .listRobots()
                .some(r => r.id === request.robotId && r.channelId === request.channel))
          )
            return errorResponse('robot_identity_changed', '请核对重新授权的机器人');
          if (request.key === null) {
            return provisioning
              .start(null, undefined, undefined, undefined, request.newOnly, request.robotId)
              .then(
                invitation => okay({ ...invitation, channelId: request.channel }),
                () => errorResponse('provisioning_unavailable', '无法获取二维码，请重试'),
              );
          }
          if (store.getSessionBinding(request.key))
            return errorResponse('binding_conflict', '该会话已有绑定');
          const session = await bindableSession(request.key);
          if (!session) return errorResponse('not_found', '该会话当前不可用，请刷新列表后重试');
          if (request.expectedCwd !== undefined && request.expectedCwd !== session.cwd)
            return errorResponse('session_changed', '项目目录已变更，请重新核对');
          try {
            const reserved = store.pendingRegistrationId(request.key);
            if (reserved && store.registrationChannel(reserved)?.channelId !== request.channel) {
              const pending = await registrationPending(request.key);
              if (pending) return pending;
              store.releaseRegistration(reserved);
            }
            const id = store.reserveRegistration(request.key, request.channel, !!request.newOnly);
            const retained = await credentials.get(id);
            if (!retained) store.setRegistrationCwd(id, session.cwd);
            const invitation = await provisioning.start(
              session,
              id,
              retained ?? undefined,
              store.registrationCwd(id),
              request.newOnly,
            );
            return okay({ ...invitation, channelId: request.channel });
          } catch {
            return errorResponse(
              'provisioning_unavailable',
              '无法启动扫码，请检查网络与本机数据目录后重试',
            );
          }
        });
      }
      case 'submitProvisioningPin':
        return manager(request.id)?.submitPin(request.id, request.pin)
          ? okay()
          : errorResponse('pin_rejected', '验证码未提交，请核对授权状态和验证码');
      case 'retryProvisioning':
        return serialize(async () =>
          okay(
            manager(request.id)?.retry(request.id, request.expectedCwd, request.confirmation) ?? {
              state: 'expired',
            },
          ),
        );
      case 'discardProvisioning':
        return serialize(async () =>
          okay(
            (await manager(request.id)?.discard(request.id, async id => {
              if (!store.robotAccount(id)) await credentials.delete(id);
              store.releaseRegistration(id);
            })) ?? { state: 'expired' },
          ),
        );
      case 'provisioningStatus':
      case 'cancelProvisioning': {
        const attempt =
          request.command === 'provisioningStatus'
            ? manager(request.id)?.status(request.id)
            : manager(request.id)?.cancel(request.id);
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
      case 'saveRobot':
        if (provider(request.robot.channelId ?? defaultChannel).qrOnly)
          return errorResponse('qr_required', '此通道仅支持扫码授权');
        return serialize(() =>
          request.command === 'testRobot'
            ? testRobot(request.robot)
            : saveRobot(request.robot, request.session),
        );
      case 'start':
        return serialize(async () => {
          const robots = store.listRobots().filter(robot => providers.has(robot.channelId));
          state = 'starting';
          for (const robot of robots) void fillName(robot);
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
    isRunning,
    async pauseUpgrade(timeoutMs: number) {
      if (maintenance || upgradePaused) return errorResponse('maintenance', '后台维护中');
      upgradePaused = true;
      const timer = new AbortController();
      try {
        const drained = Promise.all([bridge.quiesce(), changing]).then(() => true);
        if (!(await Promise.race([drained, delay(timeoutMs, false, { signal: timer.signal })]))) {
          resumeUpgrade();
          return errorResponse('upgrade_timeout', '等待在途任务超时，已恢复桥接');
        }
        return okay({ wasRunning: isRunning() });
      } catch (error) {
        resumeUpgrade();
        throw error;
      } finally {
        timer.abort();
      }
    },
    resumeUpgrade,
    async shutdownUpgrade() {
      upgradePaused = true;
      names.abort();
      const results = await Promise.allSettled([
        bridge.quiesce(),
        ...[...managers.values()].map(p => p.close()),
      ]);
      await serialize(disconnect);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    },
    async stop() {
      names.abort();
      await Promise.all([...managers.values()].map(p => p.close()));
      return serialize(stop);
    },
  };
}
