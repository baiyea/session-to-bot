import type { Payload } from '../../core/ports.js';

type Account = { baseUrl: string; token: string; timeoutMs: number };
export function createTencent(
  fetch: (url: string, init: RequestInit) => Promise<Response>,
  botAgent: string,
): {
  fetchQRCode(origin: string, type: string): Promise<Payload>;
  pollQRStatus(origin: string, code: string, pin?: string): Promise<Payload>;
  getUpdates(options: Account & { get_updates_buf: string }): Promise<Payload>;
  sendMessage(options: Account & { body: Payload }): Promise<Payload>;
};
