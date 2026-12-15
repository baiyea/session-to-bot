import { Buffer } from 'node:buffer';
import { createPublicKey, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { getAsset, isSea } from 'node:sea';

export const RELEASE_REPO = 'baiyea/session-to-bot';
export const RELEASE_INDEX_NAME = 'update-v1.json';
export const RELEASE_INDEX_MAX_BYTES = 16 * 1024;
export const RELEASE_KEYS_ASSET = 'release-public-keys.json';

const suffixes = { dmg: 'darwin-arm64.dmg', setup: 'win32-x64-Setup.exe', zip: 'win32-x64.zip' };
export type ReleaseKind = keyof typeof suffixes;
export const RELEASE_KINDS = Object.freeze(Object.keys(suffixes) as ReleaseKind[]);

export type ReleaseAsset = { kind: ReleaseKind; name: string; size: number; sha256: string };
export type ReleaseIndex = {
  schema: 1;
  dataFormat: 'stb-jsonl-v1';
  repo: typeof RELEASE_REPO;
  version: string;
  assets: ReleaseAsset[];
};

function versionParts(version: unknown): [number, number, number] {
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error('Invalid release version');
  }
  const [major, minor, patch] = version.split('.').map(Number);
  if (![major, minor, patch].every(Number.isSafeInteger))
    throw new Error('Invalid release version');
  return [major, minor, patch];
}

export function compareReleaseVersions(left: string, right: string): number {
  const a = versionParts(left);
  const b = versionParts(right);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

export function releaseAssetName(version: string, kind: ReleaseKind): string {
  versionParts(version);
  if (!Object.hasOwn(suffixes, kind)) throw new Error('Invalid release asset kind');
  return `session-to-bot-${version}-${suffixes[kind]}`;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function keyIdValid(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 64 && !/[^A-Za-z0-9._-]/.test(id);
}

export function readReleaseKeys(json: string): ReadonlyMap<string, KeyObject> {
  if (Buffer.byteLength(json) > RELEASE_INDEX_MAX_BYTES)
    throw new Error('Invalid release key set size');
  const data: unknown = JSON.parse(json);
  if (!record(data)) throw new Error('Invalid release key set');
  return new Map(
    Object.entries(data).map(([id, pem]) => {
      if (
        !keyIdValid(id) ||
        typeof pem !== 'string' ||
        !pem.startsWith('-----BEGIN PUBLIC KEY-----\n')
      ) {
        throw new Error('Invalid release public key');
      }
      const key = createPublicKey(pem);
      if (
        key.asymmetricKeyType !== 'ed25519' ||
        key.export({ type: 'spki', format: 'pem' }).toString().trimEnd() !== pem.trimEnd()
      ) {
        throw new Error('Expected an Ed25519 SPKI release public key');
      }
      return [id, key];
    }),
  );
}

export function bundledReleaseKeys(): ReadonlyMap<string, KeyObject> {
  if (!isSea()) return new Map();
  return readReleaseKeys(getAsset(RELEASE_KEYS_ASSET, 'utf8'));
}

function base64(value: unknown): Buffer {
  if (typeof value !== 'string' || !value) throw new Error('Invalid release index base64');
  const decoded = Buffer.from(value, 'base64');
  if (decoded.toString('base64') !== value) throw new Error('Invalid release index base64');
  return decoded;
}

function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

export function verifyReleaseIndex(
  bytes: Uint8Array,
  keys: ReadonlyMap<string, KeyObject>,
): ReleaseIndex {
  if (!bytes.byteLength || bytes.byteLength > RELEASE_INDEX_MAX_BYTES)
    throw new Error('Invalid release index size');
  const envelope = parseJson(bytes);
  if (!record(envelope) || !keyIdValid(envelope.keyId))
    throw new Error('Invalid release index key ID');
  const key = keys.get(envelope.keyId);
  if (!key || key.type !== 'public' || key.asymmetricKeyType !== 'ed25519')
    throw new Error('Unknown release index key');
  const payload = base64(envelope.payload);
  const signature = base64(envelope.signature);
  if (signature.length !== 64 || !verify(null, payload, key, signature))
    throw new Error('Invalid release index signature');

  const index = parseJson(payload);
  if (
    !record(index) ||
    index.schema !== 1 ||
    index.dataFormat !== 'stb-jsonl-v1' ||
    index.repo !== RELEASE_REPO ||
    typeof index.version !== 'string' ||
    !Array.isArray(index.assets) ||
    index.assets.length !== RELEASE_KINDS.length
  ) {
    throw new Error('Invalid release index payload');
  }
  const { version } = index;
  versionParts(version);
  const assets: ReleaseAsset[] = index.assets.map((asset: unknown) => {
    if (!record(asset)) throw new Error('Invalid release asset');
    const { kind, name, size, sha256 } = asset;
    if (
      typeof kind !== 'string' ||
      !RELEASE_KINDS.includes(kind as ReleaseKind) ||
      name !== releaseAssetName(version, kind as ReleaseKind) ||
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      typeof sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(sha256)
    ) {
      throw new Error('Invalid release asset');
    }
    return { kind: kind as ReleaseKind, name, size, sha256 };
  });
  if (new Set(assets.map(asset => asset.kind)).size !== RELEASE_KINDS.length) {
    throw new Error('Duplicate release asset kind');
  }
  return { schema: 1, dataFormat: 'stb-jsonl-v1', repo: RELEASE_REPO, version, assets };
}
