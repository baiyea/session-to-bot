import { qrAuth } from '../qr.js';
import { provisioner } from './provisioning.js';
import { weixinPort } from './adapter.js';
export function auth() {
  const port = weixinPort({ read: () => '', write: () => {} });
  return qrAuth(provisioner(), async fields => {
    const credentials = port.validate(fields);
    return { name: port.pendingName, credentials, account: port.account(credentials) };
  });
}
