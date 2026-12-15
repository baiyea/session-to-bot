import { qrAuth } from '../qr.js';
import { createFeishuProvisioner } from './provisioning.js';
import { feishuPort } from './adapter.js';
export function auth() {
  const port = feishuPort();
  return qrAuth(createFeishuProvisioner(), async fields => {
    const credentials = port.validate(fields);
    const name = await port.lookup!(credentials, AbortSignal.timeout(10000)).catch(() => undefined);
    return { name: name || port.pendingName, credentials, account: port.account(credentials) };
  });
}
