import { describe, expect, it } from 'vitest'
import { createProgram } from './main.js'
import manifest from '../../package.json'

describe('CLI', () => {
  it('reports the packaged version', () => {
    expect(createProgram().version()).toBe(manifest.version)
  })

  it('prints exactly one JSON result when the daemon is stopped', async () => {
    const lines: string[] = []
    const program = createProgram({
      write: line => lines.push(line),
      request: async () => ({ ok: false, code: 'unavailable', message: 'offline' }),
    })
    await program.parseAsync(['status', '--json'], { from: 'user' })
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0])).toMatchObject({ state: 'stopped' })
  })
})
