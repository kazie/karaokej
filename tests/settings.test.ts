import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, parseSettings } from '../src/shared/settings'

describe('parseSettings', () => {
  it('falls back to the defaults', () => {
    for (const stored of [undefined, null, 'nonsense', {}])
      expect(parseSettings(stored)).toEqual(DEFAULT_SETTINGS)
  })

  it('takes any pause length up to an hour', () => {
    for (const breakMs of [0, 7000, 42_000, 3_600_000])
      expect(parseSettings({ breakMs }).breakMs).toBe(breakMs)
    for (const breakMs of [-1, 1.5, 3_600_001, null]) expect(parseSettings({ breakMs }).breakMs).toBe(0)
  })

  it('takes any lead-in up to a minute', () => {
    expect(parseSettings({ leadInMs: 2500 }).leadInMs).toBe(2500)
    expect(parseSettings({ leadInMs: 60_001 })).toEqual(DEFAULT_SETTINGS)
  })

  it('ignores unknown keys and invalid values', () => {
    const stored = {
      autoSkipInterludes: 'yes',
      leadInMs: 2000,
      highlight: 7,
      outline: 'huge',
      backgroundFit: 'stretch',
      scrolling: 'backwards',
      motion: 'down',
      textWeight: 'thin',
      singers: 'choir',
      removedSetting: true,
    }
    expect(parseSettings(stored)).toEqual({ ...DEFAULT_SETTINGS, leadInMs: 2000 })
  })
})
