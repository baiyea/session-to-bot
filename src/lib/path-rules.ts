import type { PlatformPath } from 'node:path';

// Internal lexical checks. Never infer the dialect from the input string.
export function qualified(rules: PlatformPath, value: string) {
  if (typeof value !== 'string' || value.includes('\0') || !rules.isAbsolute(value)) return false;
  if (rules.sep === '/') return !value.split('/').includes('..');
  const parts = value.split(/[\\/]/);
  const drive = /^[a-z]:$/i.test(parts[0]);
  const unc =
    parts[0] === '' &&
    parts[1] === '' &&
    !!parts[2] &&
    !!parts[3] &&
    parts[2] !== '.' &&
    parts[2] !== '?' &&
    parts[3] !== '.';
  return (drive || unc) && !parts.includes('..');
}

export function strictChild(rules: PlatformPath, root: string, path: string) {
  if (!qualified(rules, root) || !qualified(rules, path)) return false;
  const rel = rules.relative(root, path);
  return rel !== '' && !rules.isAbsolute(rel) && rel.split(rules.sep)[0] !== '..';
}
