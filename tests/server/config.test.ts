import { describe, expect, it } from 'vitest'
import { loadConfig } from '../../server/config'

describe('loadConfig', () => {
  const rescanSeconds = (minutes?: string) =>
    loadConfig({ KARAOKEJ_LIBRARY: '/songs', KARAOKEJ_RESCAN_MINUTES: minutes }).rescanInterval?.total(
      'seconds',
    )

  it('reads how often to re-index, in minutes', () => {
    expect(rescanSeconds('60')).toBe(3600)
    expect(rescanSeconds('0.5')).toBe(30)
  })

  it('counts a longer interval than a timer can hold as the longest one', () => {
    expect(rescanSeconds('35791')).toBe(35791 * 60)
    for (const text of ['35792', '43200', '1e300', '1e307']) {
      // The most that `setInterval` takes is 2,147,483,647 ms.
      expect(rescanSeconds(text)).toBe(2_147_483)
    }
  })

  it('re-indexes only on request when that is unset, 0 or nonsense', () => {
    for (const text of [undefined, '', '0', '-5', 'often', 'Infinity']) {
      expect(rescanSeconds(text)).toBeUndefined()
    }
  })

  const missingHours = (days?: string) =>
    loadConfig({ KARAOKEJ_LIBRARY: '/songs', KARAOKEJ_MISSING_DAYS: days }).missingPeriod.total('hours')

  it('keeps a missing song for 7 days unless told otherwise', () => {
    for (const text of [undefined, '', '  ']) expect(missingHours(text)).toBe(7 * 24)
  })

  it('reads how long to keep a missing song, in days', () => {
    expect(missingHours('0')).toBe(0)
    expect(missingHours('0.5')).toBe(12)
    expect(missingHours('30')).toBe(30 * 24)
    // Far longer than anyone needs still means a very long time.
    expect(missingHours('1e20')).toBeGreaterThan(1000 * 365 * 24)
  })

  it('refuses to guess how long to keep a missing song', () => {
    for (const text of ['-1', 'soon', 'Infinity']) {
      expect(() => missingHours(text)).toThrow(/KARAOKEJ_MISSING_DAYS must be a number of days, 0 or more/)
    }
  })

  const playStats = (text?: string) =>
    loadConfig({ KARAOKEJ_LIBRARY: '/songs', KARAOKEJ_PLAY_STATS: text }).playStats

  it('counts plays unless that is turned off', () => {
    for (const text of [undefined, '', 'on']) expect(playStats(text)).toBe(true)
    expect(playStats('off')).toBe(false)
  })

  it('refuses to start rather than guess whether to count plays', () => {
    for (const text of ['false', 'no', '0', 'OFF', ' ']) {
      expect(() => playStats(text)).toThrow(/KARAOKEJ_PLAY_STATS must be "on" or "off"/)
    }
  })
})
