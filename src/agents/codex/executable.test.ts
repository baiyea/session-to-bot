import { expect, it } from 'vitest'
import { windowsCodex } from './executable.js'

it('finds the Windows npm CLI script when only a codex.cmd shim is on PATH', () => {
  const wrapper = 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd'
  const script = 'C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'
  expect(windowsCodex([wrapper], candidate => candidate === script)).toBe(script)
  expect(windowsCodex(['C:\\Tools\\codex.exe', wrapper], () => true)).toBe('C:\\Tools\\codex.exe')
})
