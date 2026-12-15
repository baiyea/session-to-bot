import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { assemble as createRuntime } from '../bootstrap/registry.js';
import { openStore } from '../infrastructure/sqlite/store.js';
import type { InboundMessage, ProvisioningInvitation, SessionSummary } from '../core/models.js';
import { createRuntime as runtimeWithPorts } from './runtime.js';
import type { AgentPort, ChannelPort, Outcome } from '../core/ports.js';

it('restricts QR-only reauthorization to the selected identity and requires confirmation', async () => {
  const store = openStore(':memory:');
  const robot = { channelId: 'qr', name: '助手', id: 'r' };
  const previous = { identity: 'original', token: 'private-old' };
  const next = { identity: 'other', token: 'private-next' };
  store.addRobot(robot, previous.identity, previous);
  store.bindSession(robot.id, workspaceSession, 'desktop-queue');
  const binding = store.getRobotBinding(robot.id)!;
  store.accept({
    chat: { robotId: robot.id, chatId: 'owner' },
    chatName: '单聊',
    senderId: 'owner',
    senderName: '本人',
    messageId: 'original',
    text: '原消息',
    replyTarget: { type: 'direct', id: 'owner' },
  });
  const port: ChannelPort = {
    id: 'qr',
    name: '扫码',
    qrOnly: true,
    pendingName: '助手',
    needsName: () => false,
    validate: value => value,
    publicError: () => '失败',
    account: value => String(value.identity),
    publicId: value => String(value.identity),
    connection: () => ({
      connected: true,
      connect: vi.fn(),
      disconnect: vi.fn(),
      sendText: vi.fn(),
    }),
    provisioner: {
      begin: async () => ({
        verificationUrl: 'https://example.org',
        deviceCode: 'private-code',
        expiresAt: Date.now() + 60_000,
        intervalMs: 1,
      }),
      waitForRobot: async () => next,
    },
  };
  const runtime = runtimeWithPorts({
    store,
    credentials: store.credentials,
    providers: new Map([[port.id, port]]),
    defaultChannel: port.id,
    agents: new Map(),
    defaultAgent: 'codex',
    openWeb: vi.fn(),
  });
  const scan = async () => {
    const response = await runtime.handle({
      command: 'startProvisioning',
      channel: 'qr',
      robotId: robot.id,
      key: null,
    });
    if (!response.ok) throw new Error(response.message);
    const invitation = response.data as ProvisioningInvitation;
    expect(invitation.verificationUrl).toBeUndefined();
    const id = invitation.id;
    return { id, status: () => runtime.handle({ command: 'provisioningStatus', id }) };
  };
  try {
    for (const command of ['testRobot', 'saveRobot'] as const)
      expect(
        await runtime.handle({ command, robot: { ...robot, fields: previous } }),
      ).toMatchObject({ ok: false, code: 'qr_required' });
    const wrong = await scan();
    await vi.waitFor(async () =>
      expect(await wrong.status()).toMatchObject({
        data: { state: 'failed', retryable: false, message: expect.stringContaining('身份') },
      }),
    );
    expect(store.listRobots()).toHaveLength(1);
    next.identity = 'original';
    const same = await scan();
    const confirmation = await vi.waitFor(async () => {
      const result = await same.status();
      if (!result.ok) throw new Error();
      expect(JSON.stringify(result)).not.toContain('private');
      return (result.data as { update: { confirmation: string } }).update.confirmation;
    });
    expect(await store.credentials.get(robot.id)).toEqual(previous);
    await runtime.handle({ command: 'retryProvisioning', id: same.id, confirmation });
    await vi.waitFor(async () =>
      expect(await same.status()).toMatchObject({
        data: { state: 'saved', robotId: robot.id },
      }),
    );
    expect(await store.credentials.get(robot.id)).toEqual(next);
    expect(store.getRobotBinding(robot.id)).toEqual(binding);
    expect(store.listRobotMessages(binding.id).items).toMatchObject([{ text: '原消息' }]);
  } finally {
    await runtime.stop();
    store.close();
  }
});

const workspaceSession: SessionSummary = {
  agent: 'codex',
  sessionId: 'existing',
  cwd: '/work',
  title: '检查发布',
};

it('leaves a persisted robot stopped if its channel is no longer enabled', async () => {
  const store = openStore(':memory:');
  store.addRobot({ id: 'old', name: '助手', channelId: 'disabled' }, 'identity');
  const runtime = workspaceRuntime(store);
  try {
    expect(await runtime.handle({ command: 'start' })).toMatchObject({
      data: { state: 'running', robots: [{ id: 'old', status: 'stopped' }] },
    });
    expect(
      await runtime.handle({
        command: 'bind',
        binding: { robotId: 'old', session: workspaceSession },
      }),
    ).toMatchObject({ ok: false, code: 'unavailable' });
  } finally {
    await runtime.stop();
    store.close();
  }
});

function workspaceRuntime(
  store: ReturnType<typeof openStore>,
  listSessions = async () => [workspaceSession],
) {
  return createRuntime({
    store,
    agent: { listSessions },
    credentials: { get: async () => null, set: async () => {}, delete: async () => {} },
    openWeb: async () => new URL('http://127.0.0.1'),
  });
}

it('preserves a staged receipt and explains how to unblock a disabled registration', async () => {
  const store = openStore(':memory:');
  const staged = store.reserveRegistration(workspaceSession, 'disabled', true);
  await store.credentials.set(staged, { token: 'private' });
  const runtime = createRuntime({
    store,
    credentials: store.credentials,
    agent: { listSessions: async () => [workspaceSession] },
    openWeb: vi.fn(),
  });
  try {
    const result = await runtime.handle({
      command: 'startProvisioning',
      channel: 'feishu',
      key: workspaceSession,
    });
    expect(result).toMatchObject({
      code: 'provisioning_pending',
      message: expect.stringContaining('恢复'),
    });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(await store.credentials.get(staged)).toEqual({ token: 'private' });
  } finally {
    await runtime.stop();
    store.close();
  }
});

it('runs with no robots and connects the first robot without restarting', async () => {
  const store = openStore(':memory:');
  const adapter = { connect: vi.fn(), disconnect: vi.fn(), connected: true, sendText: vi.fn() };
  const runtime = createRuntime({
    store,
    credentials: store.credentials,
    agent: { listSessions: async () => [] },
    openWeb: async () => new URL('http://localhost'),
    channel: () => adapter,
  });
  const running = {
    ok: true,
    data: {
      state: 'running',
      robots: [],
      channels: [{ id: 'dingtalk' }, { id: 'feishu', setup: 'qr' }],
    },
  };
  try {
    await expect(runtime.handle({ command: 'start' })).resolves.toMatchObject(running);
    await expect(runtime.handle({ command: 'status' })).resolves.toMatchObject(running);
    expect(adapter.connect).not.toHaveBeenCalled();
    await expect(
      runtime.handle({
        command: 'saveRobot',
        robot: { name: 'First', appKey: 'test', appSecret: 'test' },
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(adapter.connect).toHaveBeenCalledOnce();
    const robot = { name: 'same', appKey: 'test', appSecret: 'test' };
    expect(await runtime.handle({ command: 'testRobot', robot })).toMatchObject({ ok: true });
    expect(
      await runtime.handle({ command: 'testRobot', robot: { ...robot, appSecret: 'different' } }),
    ).toMatchObject({ ok: false });
    expect(adapter.connect).toHaveBeenCalledOnce();
    await expect(runtime.handle({ command: 'status' })).resolves.toMatchObject({
      data: { state: 'running', robots: [{ status: 'connected' }] },
    });
    adapter.connected = false;
    await expect(runtime.handle({ command: 'status' })).resolves.toMatchObject({
      data: { state: 'error' },
    });
  } finally {
    await runtime.stop();
    store.close();
  }
});

it('shows a binding if its agent is unavailable and reports robot status independently', async () => {
  const store = openStore(':memory:');
  try {
    store.addRobot({ channelId: 'dingtalk', ...{ id: 'robot', name: '检查助手' } }, 'account');
    store.bindSession('robot', workspaceSession, 'desktop-queue');
    const runtime = workspaceRuntime(store, async () => {
      throw new Error('offline');
    });
    await expect(
      runtime.handle({ command: 'listWorkspaceSessions', agent: 'codex' }),
    ).resolves.toMatchObject({
      ok: true,
      data: {
        unavailable: true,
        items: [{ sessionId: 'existing', binding: { robotName: '检查助手' } }],
      },
    });
    await expect(
      runtime.handle({ command: 'getSessionWorkspace', key: workspaceSession }),
    ).resolves.toMatchObject({
      ok: true,
      data: { agentStatus: 'unavailable', binding: { status: 'stopped' } },
    });
  } finally {
    store.close();
  }
});

it('binds an existing robot without a chat and revokes the robot binding from the same API', async () => {
  const store = openStore(':memory:');
  try {
    const robot = { id: 'robot', name: 'Existing robot' };
    const runtime = workspaceRuntime(store);
    const request = {
      command: 'bind',
      binding: { robotId: robot.id, session: workspaceSession },
    } as const;
    await expect(runtime.handle(request)).resolves.toMatchObject({ ok: false, code: 'not_found' });
    store.addRobot({ channelId: 'dingtalk', ...robot }, 'account');
    expect(store.listChats()).toEqual([]);
    await expect(runtime.handle(request)).resolves.toMatchObject({
      ok: true,
      data: { robotId: robot.id },
    });
    const binding = store.getRobotBinding(robot.id)!;
    await expect(runtime.handle({ command: 'listBindings' })).resolves.toEqual({
      ok: true,
      data: [binding],
    });
    await expect(runtime.handle({ command: 'unbind', robotId: robot.id })).resolves.toMatchObject({
      ok: true,
    });
    expect(store.getRobotBinding(robot.id)).toBeUndefined();
  } finally {
    store.close();
  }
});

it('keeps a replacement binding when the user confirmed an earlier one', async () => {
  const store = openStore(':memory:');
  try {
    const robotId = 'robot';
    const earlier = store.bindSession(robotId, workspaceSession, 'desktop-queue');
    store.unbindSession(robotId);
    const replacement = store.bindSession(
      robotId,
      {
        agent: 'codex',
        sessionId: 'replacement',
        cwd: workspaceSession.cwd,
      },
      'desktop-queue',
    );
    const runtime = workspaceRuntime(store);
    await expect(
      runtime.handle({ command: 'unbind', robotId, bindingId: earlier.id }),
    ).resolves.toMatchObject({ ok: false, code: 'binding_changed' });
    expect(store.getRobotBinding(robotId)).toEqual(replacement);
    await expect(
      runtime.handle({ command: 'unbind', robotId, bindingId: replacement.id }),
    ).resolves.toMatchObject({ ok: true });
    expect(store.getRobotBinding(robotId)).toBeUndefined();
  } finally {
    store.close();
  }
});

it('returns only the active binding history through the control API', async () => {
  const store = openStore(':memory:');
  try {
    const chat = { robotId: 'robot', chatId: 'chat' };
    const incoming = (text: string) => ({
      chat,
      chatName: '单聊',
      senderId: 'owner',
      senderName: 'Owner',
      messageId: text,
      text,
      replyTarget: { type: 'direct' as const, id: 'owner' },
    });
    store.bindSession(chat.robotId, workspaceSession, 'desktop-queue');
    store.accept(incoming('old'));
    store.unbindSession(chat.robotId);
    const runtime = workspaceRuntime(store);
    await expect(
      runtime.handle({ command: 'listRobotMessages', key: workspaceSession }),
    ).resolves.toMatchObject({ ok: true, data: { items: [] } });
    store.bindSession(chat.robotId, workspaceSession, 'desktop-queue');
    store.accept(incoming('recent'));
    await expect(
      runtime.handle({ command: 'listRobotMessages', key: workspaceSession }),
    ).resolves.toMatchObject({
      ok: true,
      data: {
        bindingId: store.getSessionBinding(workspaceSession)!.id,
        items: [expect.objectContaining({ text: 'recent' })],
      },
    });
  } finally {
    store.close();
  }
});

it('keeps the title and busy status of an active Codex session', async () => {
  const store = openStore(':memory:');
  try {
    const active = { ...workspaceSession, availability: 'busy' as const };
    const runtime = workspaceRuntime(store, async () => [active]);
    await expect(
      runtime.handle({ command: 'listWorkspaceSessions', agent: 'codex' }),
    ).resolves.toMatchObject({ ok: true, data: { items: [{ title: active.title }] } });
    await expect(
      runtime.handle({ command: 'getSessionWorkspace', key: active }),
    ).resolves.toMatchObject({ ok: true, data: { agentStatus: 'busy' } });
  } finally {
    store.close();
  }
});

it('stores DingTalk credentials separately and resumes the pending task only on its original session', async () => {
  const store = openStore(':memory:');
  let confirm!: (receipt: { appKey: string; appSecret: string }) => void;
  const receipt = new Promise<{ appKey: string; appSecret: string }>(resolve => {
    confirm = resolve;
  });
  const set = vi.fn(async () => {});
  const runtime = createRuntime({
    store,
    credentials: { get: async () => null, set, delete: async () => {} },
    agent: { listSessions: async () => [workspaceSession] },
    openWeb: async () => new URL('http://127.0.0.1'),
    provisioner: {
      begin: async () => ({
        verificationUrl: 'https://open-dev.dingtalk.com/openapp/registration/openClaw',
        expiresAt: Date.now() + 30_000,
        deviceCode: 'private device',
        intervalMs: 2_000,
      }),
      waitForRobot: () => receipt,
    },
  });
  try {
    const key = { agent: workspaceSession.agent, sessionId: workspaceSession.sessionId };
    const response = await runtime.handle({
      command: 'startProvisioning',
      channel: 'dingtalk',
      key,
    });
    expect(response.ok).toBe(true);
    if (!response.ok) throw new Error(response.message);
    const invitation = response.data as ProvisioningInvitation;
    await expect(runtime.handle({ command: 'getSessionWorkspace', key })).resolves.toMatchObject({
      ok: true,
      data: { provisioning: { id: invitation.id } },
    });
    confirm({ appKey: 'private-app', appSecret: 'credential-only' });
    await vi.waitFor(async () => {
      const status = await runtime.handle({ command: 'provisioningStatus', id: invitation.id });
      expect(status).toMatchObject({
        ok: true,
        data: { state: 'bound', binding: { session: key } },
      });
      expect(JSON.stringify(status)).not.toContain('credential-only');
    });
    const stored = store.getSessionBinding(key)!;
    expect(set).toHaveBeenCalledWith(stored.robotId, {
      appKey: 'private-app',
      appSecret: 'credential-only',
    });
    await expect(runtime.handle({ command: 'getSessionWorkspace', key })).resolves.toMatchObject({
      ok: true,
      data: { binding: { id: stored.id } },
    });
    await expect(
      runtime.handle({ command: 'startProvisioning', channel: 'dingtalk', key }),
    ).resolves.toMatchObject({ ok: false, code: 'binding_conflict' });
  } finally {
    confirm({ appKey: 'private-app', appSecret: 'credential-only' });
    await runtime.stop();
    store.close();
  }
});

it.each([false, true])(
  'recovers a confirmed robot after daemon restart (already configured: %s)',
  async alreadyConfigured => {
    const store = openStore(':memory:');
    const robot = { id: 'manual-robot', name: 'Manual robot' };
    const chat = { robotId: robot.id, chatId: 'direct' };
    store.addRobot({ channelId: 'dingtalk', ...robot }, 'manual-account');
    store.accept({
      chat,
      chatName: 'Direct',
      senderId: 'owner',
      senderName: 'Owner',
      messageId: 'discovery',
      text: 'discover',
      replyTarget: { type: 'direct', id: 'owner' },
    });
    let confirm!: (receipt: { appKey: string; appSecret: string }) => void;
    const waitForRobot = new Promise<{ appKey: string; appSecret: string }>(resolve => {
      confirm = resolve;
    });
    const entries = new Map<string, { appKey: string; appSecret: string }>();
    if (alreadyConfigured) {
      store.addRobot(
        { channelId: 'dingtalk', ...{ id: 'existing-scan-robot', name: 'Existing robot' } },
        createHash('sha256').update('new-app').digest('hex'),
      );
      entries.set('existing-scan-robot', { appKey: 'new-app', appSecret: 'new-secret' });
    }
    const begin = vi.fn(async () => ({
      verificationUrl: 'https://open-dev.dingtalk.com/openapp/registration/openClaw',
      expiresAt: Date.now() + 30_000,
      deviceCode: 'device',
      intervalMs: 2_000,
    }));
    const options: Parameters<typeof createRuntime>[0] = {
      store,
      credentials: {
        get: async id => entries.get(id) ?? null,
        set: async (id, secret) => {
          entries.set(id, secret);
        },
        delete: async id => {
          entries.delete(id);
        },
      },
      agent: { listSessions: async () => [workspaceSession] },
      openWeb: async () => new URL('http://127.0.0.1'),
      robotName: async () => '平台名称',
      provisioner: { begin, waitForRobot: () => waitForRobot },
    };
    let runtime = createRuntime(options);
    const key = { agent: workspaceSession.agent, sessionId: workspaceSession.sessionId };
    const start = { command: 'startProvisioning', channel: 'dingtalk', key } as const;
    try {
      const write = vi.spyOn(store, 'provisionRobot').mockImplementationOnce(() => {
        throw new Error('disk unavailable');
      });
      const response = await runtime.handle(start);
      if (!response.ok) throw new Error(response.message);
      const { id } = response.data as ProvisioningInvitation;
      await expect(
        runtime.handle({ command: 'bind', binding: { robotId: robot.id, session: key } }),
      ).resolves.toMatchObject({ ok: false, code: 'provisioning_pending' });
      confirm({ appKey: 'new-app', appSecret: 'new-secret' });
      await vi.waitFor(async () => {
        expect(await runtime.handle({ command: 'provisioningStatus', id })).toMatchObject({
          ok: true,
          data: { state: 'failed', retryable: true },
        });
      });
      await runtime.stop();
      options.agent.listSessions = async () => [{ ...workspaceSession, cwd: '/moved' }];
      runtime = createRuntime(options);
      const resumed = await runtime.handle(start);
      if (!resumed.ok) throw new Error(resumed.message);
      const retryId = (resumed.data as ProvisioningInvitation).id;
      const retryStatus = () => runtime.handle({ command: 'provisioningStatus', id: retryId });
      expect(await retryStatus()).toMatchObject({
        data: { state: 'failed', appKey: 'new-app', originalCwd: '/work' },
      });
      expect(store.getSessionBinding(key)).toBeUndefined();
      await runtime.handle({ command: 'retryProvisioning', id: retryId, expectedCwd: '/stale' });
      await vi.waitFor(async () =>
        expect(await retryStatus()).toMatchObject({ data: { state: 'failed' } }),
      );
      expect(store.getSessionBinding(key)).toBeUndefined();
      await runtime.handle({ command: 'retryProvisioning', id: retryId, expectedCwd: '/moved' });
      await vi.waitFor(() => expect(store.getSessionBinding(key)).toBeDefined());
      const bound = store.getSessionBinding(key)!;
      await vi.waitFor(() =>
        expect(store.listRobots().find(item => item.id === bound.robotId)?.name).toBe(
          alreadyConfigured ? 'Existing robot' : '平台名称',
        ),
      );
      if (alreadyConfigured) expect(bound.robotId).toBe('existing-scan-robot');
      expect(store.pendingRegistrationId(key)).toBeUndefined();
      expect(entries.get(bound.robotId)).toEqual({ appKey: 'new-app', appSecret: 'new-secret' });
      expect(begin).toHaveBeenCalledOnce();
      expect(entries.size).toBe(1);
      expect(write).toHaveBeenCalledTimes(2);
    } finally {
      confirm({ appKey: 'new-app', appSecret: 'new-secret' });
      await runtime.stop();
      store.close();
    }
  },
);

it('allows a fresh scan after an occupied robot is selected without disturbing its existing binding', async () => {
  const store = openStore(':memory:');
  const occupied = { ...workspaceSession, sessionId: 'occupied' };
  const bot = { id: 'occupied-robot', name: 'Existing robot' };
  store.addRobot(
    { channelId: 'dingtalk', ...bot },
    createHash('sha256').update('occupied-app').digest('hex'),
  );
  store.bindSession(bot.id, occupied, 'desktop-queue');
  const original = store.getRobotBinding(bot.id);
  const waitForRobot = vi
    .fn()
    .mockResolvedValueOnce({ appKey: 'occupied-app', appSecret: 'occupied-secret' })
    .mockResolvedValueOnce({ appKey: 'new-app', appSecret: 'new-secret' });
  const runtime = createRuntime({
    store,
    credentials: { get: async () => null, set: async () => {}, delete: async () => {} },
    agent: { listSessions: async () => [workspaceSession, occupied] },
    openWeb: async () => new URL('http://127.0.0.1'),
    provisioner: {
      begin: async () => ({
        verificationUrl: 'https://open-dev.dingtalk.com/openapp/registration/openClaw',
        expiresAt: Date.now() + 30_000,
        deviceCode: 'device',
        intervalMs: 2_000,
      }),
      waitForRobot,
    },
  });
  const start = {
    command: 'startProvisioning',
    channel: 'dingtalk',
    key: workspaceSession,
  } as const;
  try {
    const first = await runtime.handle(start);
    if (!first.ok) throw new Error(first.message);
    const invitation = first.data as ProvisioningInvitation;
    await vi.waitFor(async () => {
      expect(
        await runtime.handle({ command: 'provisioningStatus', id: invitation.id }),
      ).toMatchObject({ ok: true, data: { state: 'failed', retryable: false } });
    });
    const second = await runtime.handle(start);
    if (!second.ok) throw new Error(second.message);
    expect((second.data as ProvisioningInvitation).id).not.toBe(invitation.id);
    await vi.waitFor(() => expect(store.getSessionBinding(workspaceSession)).toBeDefined());
    expect(store.getRobotBinding(bot.id)).toEqual(original);
    expect(waitForRobot).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.stop();
    store.close();
  }
});

it('preserves a robot identity while permitting secret rotation', async () => {
  const store = openStore(':memory:');
  try {
    const chat = { robotId: 'bot', chatId: 'chat' };
    store.addRobot(
      { channelId: 'dingtalk', ...{ id: chat.robotId, name: 'Old' } },
      createHash('sha256').update('existing').digest('hex'),
    );
    const oldBinding = store.bindSession(
      chat.robotId,
      {
        agent: 'codex',
        sessionId: 'existing',
        cwd: process.cwd(),
      },
      'desktop-queue',
    );
    const credentials = {
      get: vi.fn(async () => ({ appKey: 'existing', appSecret: 'old' })),
      set: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
    };
    const runtime = createRuntime({
      credentials,
      store,
      agent: { listSessions: async () => [] },
      openWeb: async () => new URL('http://127.0.0.1'),
    });
    const robot = { id: chat.robotId, name: 'New', appSecret: 'rotated' };
    await expect(
      runtime.handle({ command: 'saveRobot', robot: { ...robot, appKey: 'other' } }),
    ).resolves.toMatchObject({ ok: false, code: 'robot_identity_changed' });
    expect(credentials.set).not.toHaveBeenCalled();
    await expect(
      runtime.handle({ command: 'saveRobot', robot: { ...robot, appKey: 'existing' } }),
    ).resolves.toMatchObject({ ok: true });
    expect(store.getRobotBinding(chat.robotId)).toEqual(oldBinding);
  } finally {
    store.close();
  }
});
it('keeps the current binding if the target became unavailable', async () => {
  const store = openStore(':memory:');
  try {
    store.addRobot({ channelId: 'dingtalk', ...{ id: 'robot', name: 'Robot' } }, 'account');
    const previous = store.bindSession(
      'robot',
      {
        agent: 'codex',
        cwd: workspaceSession.cwd,
        sessionId: 'previous',
      },
      'desktop-queue',
    );
    const runtime = workspaceRuntime(store, async () => [
      { ...workspaceSession, availability: 'unavailable' as const },
    ]);
    await expect(
      runtime.handle({ command: 'bind', binding: { robotId: 'robot', session: workspaceSession } }),
    ).resolves.toMatchObject({ ok: false });
    expect(store.getRobotBinding('robot')).toEqual(previous);
  } finally {
    store.close();
  }
});

it.each(['busy', 'unavailable', 'missing', 'confirmed', 'repeat', 'cancelled'] as const)(
  'checks the selected session throughout QR setup (%s)',
  async scenario => {
    const store = openStore(':memory:');
    let listed = [workspaceSession];
    const receipt = { appKey: 'demo', appSecret: 'private' };
    let confirm!: () => void;
    const first = new Promise<typeof receipt>(resolve => {
      confirm = () => resolve(receipt);
    });
    const begin = vi.fn(async () => ({
      verificationUrl: 'https://example.org',
      deviceCode: 'test',
      intervalMs: 1000,
      expiresAt: Date.now() + 30_000,
    }));
    const save = vi.fn(async () => {});
    const runtime = createRuntime({
      store,
      credentials: { get: async () => null, set: save, delete: async () => {} },
      agent: { listSessions: async () => listed },
      openWeb: async () => new URL('http://127.0.0.1'),
      provisioner: { begin, waitForRobot: () => first },
    });
    const start = {
      command: 'startProvisioning',
      channel: 'dingtalk',
      key: workspaceSession,
    } as const;
    try {
      await runtime.handle({ command: 'listWorkspaceSessions', agent: 'codex' });
      if (scenario === 'busy' || scenario === 'unavailable' || scenario === 'missing') {
        listed = scenario === 'missing' ? [] : [{ ...workspaceSession, availability: scenario }];
        expect(await runtime.handle(start)).toMatchObject({ ok: false, code: 'not_found' });
        expect(store.pendingRegistrationId(workspaceSession)).toBeFalsy();
        expect(begin).not.toHaveBeenCalled();
        return;
      }
      const response = await runtime.handle(start);
      if (!response.ok) throw new Error(response.message);
      const { id } = response.data as ProvisioningInvitation;
      const status = () => runtime.handle({ command: 'provisioningStatus', id });
      if (scenario === 'cancelled') {
        const cancel = () => runtime.handle({ command: 'cancelProvisioning', id });
        expect(await cancel()).toMatchObject({ data: { state: 'cancelled' } });
        const next = await runtime.handle(start);
        expect(next).not.toMatchObject({ data: { id } });
        expect(await status()).toMatchObject({ ok: true, data: { state: 'expired' } });
        expect(await cancel()).toMatchObject({ ok: true, data: { state: 'expired' } });
        return;
      }
      if (scenario === 'confirmed') listed = [];
      confirm();
      if (scenario === 'confirmed') {
        await vi.waitFor(async () =>
          expect(await status()).toMatchObject({ data: { state: 'failed', retryable: true } }),
        );
        expect(store.getSessionBinding(workspaceSession)).toBeUndefined();
        expect(save).toHaveBeenCalledWith(store.pendingRegistrationId(workspaceSession), receipt);
        listed = [workspaceSession];
        expect(await runtime.handle(start)).toMatchObject({ ok: true, data: { id } });
        expect(await status()).toMatchObject({ data: { state: 'failed' } });
        await runtime.handle({
          command: 'retryProvisioning',
          id,
          expectedCwd: workspaceSession.cwd,
        });
      }
      await vi.waitFor(async () =>
        expect(await status()).toMatchObject({ data: { state: 'bound' } }),
      );
      if (scenario === 'repeat') {
        const link = store.getSessionBinding(workspaceSession)!;
        await runtime.handle({ command: 'unbind', robotId: link.robotId, bindingId: link.id });
        const next = await runtime.handle(start);
        expect(next.ok && (next.data as ProvisioningInvitation).id).toEqual(expect.any(String));
        expect(begin).toHaveBeenCalledTimes(2);
        expect(next).not.toMatchObject({ data: { id } });
      }
    } finally {
      confirm();
      await runtime.stop();
      store.close();
    }
  },
);

it('rejects a changed project directory at binding time', async () => {
  const store = openStore(':memory:');
  try {
    store.addRobot({ channelId: 'dingtalk', ...{ id: 'r', name: '助手' } }, 'test');
    const runtime = workspaceRuntime(store);
    const binding = { robotId: 'r', session: workspaceSession, expectedCwd: '/previous' };
    expect(await runtime.handle({ command: 'bind', binding })).toMatchObject({
      ok: false,
      code: 'session_changed',
    });
    expect(store.getRobotBinding('r')).toBeUndefined();
  } finally {
    store.close();
  }
});

it('creates and binds atomically, exposes only the application identifier and rejects stale targets', async () => {
  const store = openStore(':memory:');
  const robot = { name: '助手', appKey: 'ding-client', appSecret: 'hidden' };
  const runtime = createRuntime({
    store,
    agent: { listSessions: async () => [workspaceSession] },
    credentials: { get: async () => robot, set: async () => {}, delete: async () => {} },
    openWeb: async () => new URL('http://localhost'),
  });
  const save = { command: 'saveRobot', robot, session: workspaceSession } as const;
  try {
    expect(
      await runtime.handle({ ...save, session: { ...workspaceSession, cwd: '/old' } }),
    ).toMatchObject({ ok: false });
    expect(store.listRobots()).toHaveLength(0);
    expect(await runtime.handle(save)).toMatchObject({ ok: true });
    const robotId = store.getSessionBinding(workspaceSession)!.robotId;
    expect(
      await runtime.handle({ ...save, robot: { ...robot, appKey: 'different' } }),
    ).toMatchObject({ ok: false });
    expect(store.listRobots()).toHaveLength(1);
    expect(await runtime.handle({ command: 'getRobotAppId', robotId })).toEqual({
      ok: true,
      data: 'ding-client',
    });
  } finally {
    store.close();
  }
});

it('saves repeated list registrations once without binding a session', async () => {
  const store = openStore(':memory:');
  const runtime = createRuntime({
    store,
    agent: { listSessions: async () => [] },
    credentials: store.credentials,
    robotName: async () => '列表名称',
    openWeb: async () => new URL('http://localhost'),
    provisioner: {
      begin: async () => ({
        verificationUrl: 'https://example.com',
        deviceCode: 'code',
        intervalMs: 1,
        expiresAt: Date.now() + 60000,
      }),
      waitForRobot: async () => ({ appKey: 'ding-list', appSecret: 'secret' }),
    },
  });
  try {
    for (let i = 0; i < 2; i++) {
      const result = await runtime.handle({
        command: 'startProvisioning',
        channel: 'dingtalk',
        key: null,
      });
      if (!result.ok) throw new Error(result.message);
      const { id } = result.data as ProvisioningInvitation;
      await vi.waitFor(async () =>
        expect(await runtime.handle({ command: 'provisioningStatus', id })).toMatchObject({
          data: { state: 'saved', robotId: store.listRobots()[0]?.id },
        }),
      );
    }
    expect(store.listRobots()).toMatchObject([{ name: '列表名称' }]);
    expect(store.listSessionBindings('codex')).toEqual([]);
  } finally {
    store.close();
  }
});

it('backfills by app identity, preserving the binding and concurrent edits', async () => {
  const store = openStore(':memory:');
  const account = (key: string) => createHash('sha256').update(key).digest('hex');
  for (const id of ['a', 'b', 'c', 'd']) {
    store.addRobot(
      { channelId: 'dingtalk', ...{ id, name: '钉钉扫码机器人 · 12345678' } },
      account(id),
    );
    await store.credentials.set(id, { appKey: id === 'd' ? 'a' : id, appSecret: 'secret' });
  }
  store.bindSession('a', workspaceSession, 'desktop-queue');
  const binding = store.getRobotBinding('a');
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  const robotName = vi.fn(async (key: string) => {
    await wait;
    if (key === 'c') throw new Error('offline');
    return key + '助手';
  });
  const runtime = createRuntime({
    store,
    credentials: store.credentials,
    robotName,
    agent: { listSessions: async () => [workspaceSession] },
    openWeb: async () => new URL('http://localhost'),
  });
  try {
    await vi.waitFor(() => expect(robotName).toHaveBeenCalledTimes(3));
    store.updateRobot({ channelId: 'dingtalk', ...{ id: 'b', name: '手动修改' } }, account('b'));
    release();
    await vi.waitFor(() =>
      expect(store.robotByAccount(account('a'), 'dingtalk')?.name).toBe('a助手'),
    );
    expect(store.robotByAccount(account('b'), 'dingtalk')?.name).toBe('手动修改');
    expect(store.getRobotBinding('a')).toEqual(binding);
    expect(await runtime.handle({ command: 'listRobots' })).toMatchObject({
      data: expect.arrayContaining([
        expect.objectContaining({
          id: 'c',
          name: '钉钉机器人（名称待确认）',
          nameError: expect.not.stringContaining('offline'),
        }),
        expect.objectContaining({ id: 'd', nameError: expect.stringContaining('凭据') }),
      ]),
    });
    robotName.mockResolvedValueOnce('c助手');
    expect(await runtime.handle({ command: 'retryRobotName', robotId: 'c' })).toMatchObject({
      ok: true,
    });
    await vi.waitFor(() =>
      expect(store.robotByAccount(account('c'), 'dingtalk')?.name).toBe('c助手'),
    );
    expect(await runtime.handle({ command: 'listRobots' })).toMatchObject({
      data: expect.arrayContaining([
        { channelId: 'dingtalk', id: 'c', name: 'c助手', status: 'stopped' },
      ]),
    });
  } finally {
    release();
    await runtime.stop();
    store.close();
  }
});

it.each(['missing', 'same', 'changed', 'session', 'discard', 'new-only'] as const)(
  'reconciles existing QR credentials (%s)',
  async scenario => {
    const store = openStore(':memory:');
    const bot = { id: 'bot', name: '自定义名' };
    const receipt = { appKey: 'ding', appSecret: 'next-private' };
    store.addRobot(
      { channelId: 'dingtalk', ...bot },
      createHash('sha256').update('ding').digest('hex'),
    );
    const target =
      scenario === 'session' || scenario === 'discard' || scenario === 'new-only'
        ? workspaceSession
        : null;
    if (!target) store.bindSession(bot.id, workspaceSession, 'desktop-queue');
    const binding = store.getRobotBinding(bot.id);
    if (scenario !== 'missing')
      await store.credentials.set(bot.id, {
        ...receipt,
        appSecret: scenario === 'same' ? receipt.appSecret : 'old-private',
      });
    const connect = vi.fn(async () => {});
    const disconnect = vi.fn(async () => {});
    const runtime = createRuntime({
      store,
      credentials: store.credentials,
      agent: { listSessions: async () => [workspaceSession] },
      channel: () => ({ connect, disconnect, connected: true, sendText: vi.fn() }),
      openWeb: async () => new URL('http://localhost'),
      provisioner: {
        begin: async () => ({
          verificationUrl: 'https://example.org',
          deviceCode: 'x',
          expiresAt: Date.now() + 60000,
          intervalMs: 1,
        }),
        waitForRobot: async () => receipt,
      },
    });
    try {
      await runtime.handle({ command: 'start' });
      connect.mockClear();
      const r = await runtime.handle({
        command: 'startProvisioning',
        channel: 'dingtalk',
        key: target,
        newOnly: scenario === 'new-only',
      });
      if (!r.ok) throw new Error(r.message);
      const { id } = r.data as ProvisioningInvitation;
      const status = async () => {
        const s = await runtime.handle({ command: 'provisioningStatus', id });
        if (!s.ok) throw new Error(s.message);
        expect(JSON.stringify(s)).not.toContain('private');
        return s.data as { state: string; update?: { confirmation: string } };
      };
      if (scenario === 'new-only') {
        await vi.waitFor(async () =>
          expect(await status()).toMatchObject({ state: 'failed', retryable: false }),
        );
        expect((await store.credentials.get(bot.id))?.appSecret).toBe('old-private');
        expect(store.getRobotBinding(bot.id)).toBeUndefined();
        expect(store.pendingRegistrationId(workspaceSession)).toBeUndefined();
        expect(connect).not.toHaveBeenCalled();
        return;
      }
      if (scenario === 'changed' || target) {
        const ask = async () => {
          const s = await status();
          expect(s).toMatchObject({
            state: 'failed',
            update: { name: bot.name, confirmation: expect.any(String) },
          });
          return s.update!.confirmation;
        };
        const first = await vi.waitFor(ask);
        expect((await store.credentials.get(bot.id))?.appSecret).toBe('old-private');
        if (scenario === 'discard') {
          const staged = store.pendingRegistrationId(workspaceSession)!;
          expect(await store.credentials.get(staged)).toEqual(receipt);
          await runtime.handle({ command: 'discardProvisioning', id });
          expect(await store.credentials.get(staged)).toBeNull();
          expect(store.pendingRegistrationId(workspaceSession)).toBeUndefined();
          expect(store.registrationCwd(staged)).toBeUndefined();
          expect((await store.credentials.get(bot.id))?.appSecret).toBe('old-private');
          expect(store.getRobotBinding(bot.id)).toBeUndefined();
          expect(connect).not.toHaveBeenCalled();
          return;
        }
        const retry = (confirmation?: string) =>
          runtime.handle({
            command: 'retryProvisioning',
            id,
            confirmation,
            expectedCwd: scenario === 'session' ? workspaceSession.cwd : undefined,
          });
        await retry();
        expect(await ask()).toBe(first);
        await store.credentials.set(bot.id, { ...receipt, appSecret: 'concurrent-private' });
        await retry(first);
        const second = await vi.waitFor(ask);
        expect(second).not.toBe(first);
        await retry(first);
        expect((await store.credentials.get(bot.id))?.appSecret).toBe('concurrent-private');
        expect(store.getRobotBinding(bot.id)).toEqual(binding);
        await retry(second);
      }
      await vi.waitFor(async () =>
        expect((await status()).state).toBe(scenario === 'session' ? 'bound' : 'saved'),
      );
      expect(await store.credentials.get(bot.id)).toEqual(receipt);
      expect(store.listRobots()).toEqual([{ ...bot, channelId: 'dingtalk' }]);
      if (binding) expect(store.getRobotBinding(bot.id)).toEqual(binding);
      expect(connect).toHaveBeenCalledTimes(scenario === 'same' ? 0 : 1);
      expect(disconnect).toHaveBeenCalledTimes(
        scenario === 'changed' || scenario === 'session' ? 1 : 0,
      );
    } finally {
      await runtime.stop();
      store.close();
    }
  },
);

it('times out an upgrade pause without aborting work, then preserves pending work on upgrade shutdown', async () => {
  const store = openStore(':memory:');
  const work = Promise.withResolvers<Outcome>();
  let accept!: (message: InboundMessage) => Promise<void>;
  const send = (messageId: string) =>
    accept({
      chat: { robotId: 'robot', chatId: 'owner' },
      chatName: '单聊',
      senderId: 'owner',
      senderName: '本人',
      messageId,
      text: messageId,
      replyTarget: { type: 'direct', id: 'owner' },
    });
  const agent: AgentPort = {
    id: 'codex',
    name: 'Codex',
    mode: 'desktop-queue',
    listSessions: async () => [workspaceSession],
    prepare: () => ({}),
    start: (task, context) => {
      if (task.text === 'active') {
        context.signal.addEventListener('abort', () => work.reject(new Error('cancelled')));
        return work.promise;
      }
      return Promise.resolve({ status: 'completed', text: task.text });
    },
  };
  const port: ChannelPort = {
    id: 'fixture',
    name: 'fixture',
    pendingName: 'fixture',
    needsName: () => false,
    validate: value => value,
    account: () => 'account',
    publicId: () => 'account',
    publicError: () => '失败',
    connection: () => ({
      connected: true,
      async connect(receive) {
        accept = receive;
      },
      async disconnect() {},
      async sendText(_target, text, _current, onSent) {
        onSent(0, text, Date.now());
      },
    }),
  };
  const robot = { id: 'robot', name: 'Bot', channelId: port.id };
  const runtime = runtimeWithPorts({
    store,
    credentials: store.credentials,
    providers: new Map([[port.id, port]]),
    defaultChannel: port.id,
    agents: new Map([[agent.id, agent]]),
    defaultAgent: agent.id,
    openWeb: vi.fn(),
  });
  try {
    store.addRobot(robot, 'account', {});
    store.bindSession(robot.id, workspaceSession, agent.mode);
    expect(await runtime.handle({ command: 'start' })).toMatchObject({ ok: true });
    await send('active');
    await vi.waitFor(() => expect(store.deliveryStatus(robot.id, 'active')).toBe('executing'));
    const pause = runtime.pauseUpgrade(10);
    await expect(send('rejected')).rejects.toThrow();
    await expect(runtime.handle({ command: 'start' })).resolves.toMatchObject({
      code: 'maintenance',
    });
    await expect(pause).resolves.toMatchObject({ ok: false, code: 'upgrade_timeout' });
    await send('retried');
    expect(store.deliveryStatus(robot.id, 'active')).toBe('executing');
    expect(store.deliveryStatus(robot.id, 'retried')).toBe('pending');

    const ready = runtime.pauseUpgrade(1000);
    work.resolve({ status: 'completed', text: 'original outcome' });
    await expect(ready).resolves.toMatchObject({ ok: true, data: { wasRunning: true } });
    await runtime.shutdownUpgrade();
    expect(store.deliveryStatus(robot.id, 'active')).toBe('reply_ready');
    expect(store.deliveryStatus(robot.id, 'retried')).toBe('pending');
    expect(store.deliveryStatus(robot.id, 'rejected')).toBeUndefined();
  } finally {
    work.resolve({ status: 'completed', text: 'original outcome' });
    await runtime.stop();
    store.close();
  }
});

it('keeps ingress and task execution paused when a robot save finishes reconnecting', async () => {
  const store = openStore(':memory:');
  const reconnecting = Promise.withResolvers<void>();
  const reconnect = Promise.withResolvers<void>();
  let accept!: (message: InboundMessage) => Promise<void>;
  const sendText = vi.fn(async () => {});
  let connections = 0;
  const robot = { id: 'robot', name: 'Bot', channelId: 'dingtalk' };
  const secret = { appKey: 'fixture', appSecret: 'secret' };
  const runtime = createRuntime({
    store,
    credentials: store.credentials,
    agent: { listSessions: async () => [workspaceSession] },
    openWeb: vi.fn(),
    channel: () => ({
      connected: true,
      async connect(receive) {
        accept = receive;
        if (++connections === 2) {
          reconnecting.resolve();
          await reconnect.promise;
        }
      },
      async disconnect() {},
      sendText,
    }),
  });
  const message = {
    chat: { robotId: robot.id, chatId: 'owner' },
    chatName: '单聊',
    senderId: 'owner',
    senderName: '本人',
    messageId: 'during-maintenance',
    text: 'during-maintenance',
    replyTarget: { type: 'direct', id: 'owner' },
  } as const;
  try {
    store.addRobot(robot, createHash('sha256').update(secret.appKey).digest('hex'), secret);
    store.bindSession(robot.id, workspaceSession, 'desktop-queue');
    expect(await runtime.handle({ command: 'start' })).toMatchObject({ ok: true });
    const save = runtime.handle({ command: 'saveRobot', robot: { ...robot, ...secret } });
    await reconnecting.promise;
    const pause = runtime.pauseUpgrade(1000);
    reconnect.resolve();
    await expect(save).resolves.toMatchObject({ ok: true });
    await expect(pause).resolves.toMatchObject({ ok: true, data: { wasRunning: true } });
    await expect(accept(message)).rejects.toThrow();
    expect(store.deliveryStatus(robot.id, message.messageId)).toBeUndefined();
    expect(sendText).not.toHaveBeenCalled();

    runtime.resumeUpgrade();
    await expect(accept(message)).resolves.toBeUndefined();
    await vi.waitFor(() =>
      expect(store.deliveryStatus(robot.id, message.messageId)).toBe('unsupported'),
    );
  } finally {
    reconnect.resolve();
    await runtime.stop();
    store.close();
  }
});
