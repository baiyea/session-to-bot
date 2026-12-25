import type { HistoryRow, InboundMessage } from '../models.js';
import type { Agent, AgentResult } from '../ports.js';
import type { Source } from './robots.js';

export function bridge(
  agents: Map<string, Agent>,
  append: (row: HistoryRow) => Promise<void>,
  log: (code: string) => void = console.error,
) {
  async function record(row: HistoryRow) {
    try {
      await append(row);
    } catch {
      log('history_write_failed');
    }
  }
  return async function receive(source: Source, event: InboundMessage) {
    const { channelId, connection, binding } = source;
    const { robotId, sessionId, agent } = binding;
    const current = () => source.current() && connection.isConnected();
    if (!current() || event.chat.robotId !== robotId) return;
    const base = { channelId, robotId, chatId: event.chat.chatId, bindingId: binding.id };
    void record({
      ...base,
      type: 'in',
      messageId: event.messageId,
      time: Date.now(),
      text: event.text,
    });
    const target = {
      ...event.replyTarget,
      isCurrent: current,
      onSent: (text: string, time: number) => {
        void record({ ...base, type: 'out', text, time });
      },
    };
    if (!current()) return;
    async function send(text: string, isCurrent = current) {
      if (!isCurrent()) return;
      try {
        await connection.sendMessage({ ...target, isCurrent }, text);
      } catch {
        log('reply_failed');
      }
    }
    const worker = agents.get(agent);
    const receipt = connection.executionReceipts && worker?.intakeReceipt;
    const intake = receipt ? send(receipt) : undefined;
    if (!current()) {
      await intake;
      return;
    }
    let progress: Promise<void> | undefined;
    let finished = false;
    let result: AgentResult;
    try {
      result = await worker!.sendMessage(
        sessionId,
        event.text,
        receipt
          ? text => {
              if (!finished && !progress) progress = send(text, () => !finished && current());
            }
          : undefined,
      );
    } catch {
      result = { success: false, code: 'agent_failed', message: '执行失败，请在本机查看原会话。' };
    }
    finished = true;
    if (!result.success) log(result.code);
    await Promise.all([send(result.success ? result.text : result.message), intake, progress]);
  };
}
