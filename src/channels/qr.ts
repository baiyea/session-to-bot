import type { AuthResult } from '../core/ports.js';
import { randomUUID } from 'node:crypto';
import type { ProvisioningProvider, DeviceTicket, Payload } from './protocol.js';
type Success = Extract<AuthResult, { state: 'success' }>['robot'];
export function qrAuth(
  provider: ProvisioningProvider,
  finish: (credentials: Payload) => Promise<Success>,
) {
  const pending = new Map<
    string,
    { controller: AbortController; ticket: DeviceTicket; result: AuthResult; timer: NodeJS.Timeout }
  >();
  async function cancel(id: string) {
    const entry = pending.get(id);
    if (entry) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.controller.abort();
    }
  }
  async function status(id: string): Promise<AuthResult> {
    const entry = pending.get(id);
    if (!entry || entry.ticket.expiresAt <= Date.now()) {
      await cancel(id);
      return { state: 'expired', message: '扫码已过期' };
    }
    const result = entry.result;
    if (result.state !== 'waiting' && result.state !== 'pin_required') await cancel(id);
    return result;
  }
  return {
    cancel,
    status,
    async start(): Promise<AuthResult> {
      const controller = new AbortController();
      const ticket = await provider.begin(controller.signal);
      const id = randomUUID();
      const result = {
        state: 'waiting' as const,
        id,
        url: ticket.verificationUrl,
        expiresAt: ticket.expiresAt,
      };
      const entry = {
        controller,
        ticket,
        result: result as AuthResult,
        timer: setTimeout(
          () => void cancel(id),
          Math.max(1, ticket.expiresAt - Date.now()),
        ).unref(),
      };
      pending.set(id, entry);
      void provider
        .waitForRobot(ticket, controller.signal, event => {
          if (event.state === 'pin_required' || event.state === 'waiting')
            entry.result = { ...result, state: event.state };
        })
        .then(async credentials => {
          controller.signal.throwIfAborted();
          entry.result = { state: 'success', robot: await finish(credentials) };
        })
        .catch(() => {
          entry.result = { state: 'failed', message: '授权未完成，请重试' };
        });
      return result;
    },
    async submitPin(id: string, pin: string) {
      const entry = pending.get(id);
      if (!entry || entry.result.state !== 'pin_required' || !provider.submitPin)
        throw Error('invalid pin step');
      provider.submitPin(entry.ticket, pin);
      entry.result = { ...entry.result, state: 'waiting' };
      return status(id);
    },
  };
}
