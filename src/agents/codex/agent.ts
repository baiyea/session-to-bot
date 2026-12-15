import { version } from '../../version.js';
import type { Rpc } from './app-server.js';
export async function initializeCodex(rpc: Rpc, experimental = false) {
  await rpc.request('initialize', {
    clientInfo: { name: 'session_to_bot', title: 'SessionToBot', version },
    ...(experimental ? { capabilities: { experimentalApi: true } } : {}),
  });
  rpc.notify('initialized');
}
