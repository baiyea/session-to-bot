import { AsyncEntry } from '@napi-rs/keyring'
import type { ScannerIdentity } from './contracts.js'

export type DingTalkCredentials = { appKey: string; appSecret: string; scanner?: ScannerIdentity }

export function credentialStore(service = 'session-to-bot') {
  const entry = (robotId: string) => new AsyncEntry(service, robotId)
  return {
    async get(robotId: string): Promise<DingTalkCredentials | null> {
      const secret = await entry(robotId).getPassword()
      return secret === null ? null : JSON.parse(secret)
    },
    async set(robotId: string, credentials: DingTalkCredentials) {
      await entry(robotId).setPassword(JSON.stringify(credentials))
    },
    async delete(robotId: string) { await entry(robotId).deleteCredential() },
  }
}

export type CredentialStore = ReturnType<typeof credentialStore>
