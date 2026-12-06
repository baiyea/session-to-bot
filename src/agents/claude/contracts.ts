import type { SessionRef, AgentAdapter } from '../../core/models.js';
export type ClaudeResult = {
  status: 'completed' | 'busy' | 'approval_required' | 'failed' | 'uncertain';
  text: string;
};
export interface ClaudeAdapter extends AgentAdapter {
  execute(
    session: SessionRef,
    text: string,
    signal: AbortSignal,
    current: () => boolean,
  ): Promise<ClaudeResult>;
}
