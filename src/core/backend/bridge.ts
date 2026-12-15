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
    let result: AgentResult;
    try {
      result = await agents.get(agent)!.sendMessage(sessionId, event.text);
    } catch {
      result = { success: false, code: 'agent_failed', message: '执行失败，请在本机查看原会话。' };
    }
    if (!result.success) log(result.code);
    if (!current()) return;
    try {
      await connection.sendMessage(target, result.success ? result.text : result.message);
    } catch {
      log('reply_failed');
    }
  };
}
