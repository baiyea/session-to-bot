import { generateKeyPairSync, sign } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { expect, it } from 'vitest';
import {
  bundledReleaseKeys,
  compareReleaseVersions,
  readReleaseKeys,
  verifyReleaseIndex,
} from './release-index.ts';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const keys = new Map([['test-key', publicKey]]);
const sha256 = 'a'.repeat(64);
const assets = [
  { kind: 'dmg', name: 'session-to-bot-0.10.0-darwin-arm64.dmg', size: 20, sha256 },
  { kind: 'setup', name: 'session-to-bot-0.10.0-win32-x64-Setup.exe', size: 30, sha256 },
  { kind: 'zip', name: 'session-to-bot-0.10.0-win32-x64.zip', size: 40, sha256 },
];
const index = {
  schema: 1,
  dataFormat: 'stb-jsonl-v1',
  repo: 'baiyea/session-to-bot',
  version: '0.10.0',
  assets,
};

function encode(value: unknown) {
  const payload = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  return {
    keyId: 'test-key',
    payload: payload.toString('base64'),
    signature: sign(null, payload, privateKey).toString('base64'),
  };
}

const json = (value: unknown) => Buffer.from(JSON.stringify(value));

it('verifies the original bytes of a signed three-package index', () => {
  expect(verifyReleaseIndex(json(encode(index)), keys)).toEqual(index);
  expect(bundledReleaseKeys().size).toBe(0);
});

it('rejects a changed payload, unknown key ID, noncanonical base64 and oversized index', () => {
  const original = encode(index);
  const payload = Buffer.from(original.payload, 'base64');
  payload[payload.length - 1] = 0x20;
  expect(() =>
    verifyReleaseIndex(json({ ...original, payload: payload.toString('base64') }), keys),
  ).toThrow('signature');
  expect(() => verifyReleaseIndex(json({ ...original, keyId: 'unknown' }), keys)).toThrow('key');
  expect(() =>
    verifyReleaseIndex(json({ ...original, payload: original.payload + '\n' }), keys),
  ).toThrow();
  expect(() => verifyReleaseIndex(Buffer.alloc(128 * 1024), keys)).toThrow('size');
});

it('rejects authenticated records with invalid scope, versions or asset metadata', () => {
  for (const invalid of [
    { repo: 'fork/session-to-bot' },
    { schema: 2 },
    { dataFormat: 'unknown' },
    { version: '00.10.0' },
    { version: '0.10.0-rc.1' },
    { version: '0.10.9007199254740992' },
    { assets: assets.slice(1) },
    { assets: [assets[0], assets[0], assets[1]] },
    { assets: [{ ...assets[0], name: '../' + assets[0].name }, ...assets.slice(1)] },
    { assets: [{ ...assets[0], size: Number.MAX_SAFE_INTEGER + 1 }, ...assets.slice(1)] },
    { assets: [{ ...assets[0], size: 0 }, ...assets.slice(1)] },
    { assets: [{ ...assets[0], sha256: sha256.toUpperCase() }, ...assets.slice(1)] },
  ]) {
    expect(() => verifyReleaseIndex(json(encode({ ...index, ...invalid })), keys)).toThrow();
  }
});

it('compares exactly three safe numeric version parts', () => {
  expect(compareReleaseVersions('0.10.0', '0.9.0')).toBe(1);
  expect(compareReleaseVersions('1.0.0', '1.0.1')).toBe(-1);
  expect(compareReleaseVersions('1.0.1', '1.0.1')).toBe(0);
  expect(() => compareReleaseVersions('1.0.1\n', '1.0.1')).toThrow();
  expect(() => compareReleaseVersions('1.0.9007199254740992', '1.0.1')).toThrow();
});

it('loads only Ed25519 SPKI public keys from the bundled key format', () => {
  const exported = publicKey.export({ type: 'spki', format: 'pem' });
  const loaded = readReleaseKeys(JSON.stringify({ 'test-key': exported }));
  expect(verifyReleaseIndex(json(encode(index)), loaded)).toEqual(index);
  expect(() =>
    readReleaseKeys(
      JSON.stringify({
        'test-key': privateKey.export({ type: 'pkcs8', format: 'pem' }),
      }),
    ),
  ).toThrow();
  expect(() =>
    readReleaseKeys(
      JSON.stringify({
        'test-key': generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({
          type: 'spki',
          format: 'pem',
        }),
      }),
    ),
  ).toThrow();
});
