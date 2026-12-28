import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, LOOKS, parseSettings, readSettings } from '../src/shared/settings'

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

  it('takes pauses that have room for a bar, up to a minute, or 0 for no bar', () => {
    for (const pauseBarMs of [0, 5000, 60_000])
      expect(parseSettings({ pauseBarMs }).pauseBarMs).toBe(pauseBarMs)
    for (const pauseBarMs of [-1, 4999, 60_001])
      expect(parseSettings({ pauseBarMs })).toEqual(DEFAULT_SETTINGS)
  })

  it('ignores unknown keys and invalid values', () => {
    const stored = {
      autoSkipInterludes: 'yes',
      leadInMs: 2000,
      highlight: 7,
      outline: 'huge',
      backgroundFit: 'tiles',
      scrolling: 'backwards',
      motion: 'down',
      textWeight: 'thin',
      singers: 'choir',
      sungLines: 'gone',
      removedSetting: true,
    }
    expect(parseSettings(stored)).toEqual({ ...DEFAULT_SETTINGS, leadInMs: 2000 })
  })
})

describe('LOOKS', () => {
  it('replaces every setting for how songs look, and none of the others', () => {
    const room = { autoSkipInterludes: true, breakMs: 7000, breakAfterSkip: false, showQr: true }
    const before = parseSettings({
      ...room,
      leadInMs: 9000,
      highlight: 'instant',
      outline: 'extra',
      textWeight: 'bold',
      scrolling: 'lines',
      motion: 'up',
      singers: 'apart',
      sungLines: 'keep',
      backgroundFit: 'fill',
      pauseBarMs: 0,
    })
    expect({ ...before, ...LOOKS.karaokej }).toEqual({ ...DEFAULT_SETTINGS, ...room })
  })

  it.each(Object.entries(LOOKS))('has only values that a room can store: %s', (_, look) => {
    expect(readSettings(look)).toEqual({ valid: look, invalid: [] })
  })
})
