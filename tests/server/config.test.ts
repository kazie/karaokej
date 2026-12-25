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

  it('re-indexes only on request when that is unset, 0 or nonsense', () => {
    for (const text of [undefined, '', '0', '-5', 'often', 'Infinity']) {
      expect(rescanSeconds(text)).toBeUndefined()
    }
  })
})
