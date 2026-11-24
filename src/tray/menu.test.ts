import { describe, expect, it } from 'vitest'
import { trayMenu } from './menu.js'

describe('tray menu', () => {
  it('opens the management interface and exposes the available bridge actions', () => {
    expect(trayMenu('stopped').map(item => item.id)).toEqual(['status', 'web', 'start', 'stop', 'quit'])
    expect(trayMenu('stopped').find(item => item.id === 'start')?.enabled).toBe(true)
    expect(trayMenu('running').find(item => item.id === 'start')?.enabled).toBe(false)
    expect(trayMenu('running').find(item => item.id === 'stop')?.enabled).toBe(true)
  })
})
