import { indexPorts } from '../application/registry.js';
import { createRuntime } from '../application/runtime.js';
import { codexPort } from '../agents/codex/adapter.js';
import { claudePort } from '../agents/claude/adapter.js';
import { dingTalkPort } from '../channels/dingtalk/adapter.js';
import { feishuPort } from '../channels/feishu/adapter.js';
import { createFeishuProvisioner } from '../channels/feishu/provisioning.js';
import { weixinPort } from '../channels/weixin/adapter.js';

type Inputs = Pick<Parameters<typeof createRuntime>[0], 'store' | 'credentials' | 'openWeb'> & {
  agent: Parameters<typeof codexPort>[0];
  desktopQueue?: Parameters<typeof codexPort>[1];
  claude?: Parameters<typeof claudePort>[0];
  provisioner?: Parameters<typeof dingTalkPort>[0];
  robotName?: Parameters<typeof dingTalkPort>[1];
  channel?: Parameters<typeof dingTalkPort>[2];
  weixinEnabled?: boolean;
};
export function assemble(o: Inputs) {
  const primary = codexPort(o.agent, o.desktopQueue);
  const channel = dingTalkPort(o.provisioner, o.robotName, o.channel);
  const runtime = createRuntime({
    store: o.store,
    credentials: o.credentials,
    openWeb: o.openWeb,
    defaultAgent: primary.id,
    defaultChannel: channel.id,
    agents: indexPorts([primary, ...(o.claude ? [claudePort(o.claude)] : [])]),
    providers: indexPorts([
      channel,
      feishuPort(createFeishuProvisioner()),
      ...(o.weixinEnabled ? [weixinPort(o.store.cursors)] : []),
    ]),
  });
  return runtime;
}
