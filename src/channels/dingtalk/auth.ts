import { schema } from './schema.js';
import { dingTalkPort } from './adapter.js';
import { robotNameLookup } from './name.js';
import { nativePath } from '../../lib/path.js';
import { homedir } from 'node:os';
import type { ChannelAuth } from '../../core/ports.js';
export async function verify(input: unknown) {
  const { name, ...credentials } = schema.parse(input);
  const response = await fetch('https://api.dingtalk.com/v1.0/oauth2/accessToken', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify(credentials),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || !((await response.json()) as { accessToken?: string }).accessToken)
    throw Error('凭据无效');
  return { name, credentials };
}
export const auth: ChannelAuth = {
  async start(input) {
    const { name, credentials } = await verify(input);
    const lookup = robotNameLookup(
      nativePath(process.env.SESSION_TO_BOT_HOME || homedir() + '/.session-to-bot'),
    );
    const title =
      name || (await lookup(credentials.appKey, AbortSignal.timeout(6000)).catch(() => undefined));
    const port = dingTalkPort();
    return {
      state: 'success',
      robot: { name: title || port.pendingName, credentials, account: port.account(credentials) },
    };
  },
};
