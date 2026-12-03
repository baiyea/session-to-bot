import { expect, it, vi } from 'vitest';
import { codexExecutable, windowsCodex } from './executable.js';

it('requires an absolute native path for an explicit Codex override', () => {
  vi.stubEnv('SESSION_TO_BOT_CODEX', './codex');
  try {
    expect(() => codexExecutable()).toThrow();
  } finally {
    vi.unstubAllEnvs();
  }
});

it('finds the Windows npm CLI script when only a codex.cmd shim is on PATH', () => {
  const wrapper = 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd';
  const script =
    'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js';
  expect(windowsCodex([wrapper], candidate => candidate === script)).toBe(script);
  expect(windowsCodex(['C:\\Tools\\codex.exe', wrapper], () => true)).toBe('C:\\Tools\\codex.exe');
});
