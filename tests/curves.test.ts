import { describe, expect, it } from 'vitest'
import { curveFor, easingFor } from '../src/kfn/curves'

/** The highest and lowest points on the way, as [time, how far along]. */
function turns(transType: string): [number, number][] {
  const curve = curveFor(transType)
  const at = (i: number) => curve(i / 1000)
  return Array.from({ length: 999 }, (_, i) => i + 1)
    .filter((i) => (at(i) - at(i - 1)) * (at(i + 1) - at(i)) < 0)
    .map((i) => [i / 1000, at(i)])
}

describe('curveFor', () => {
  it('starts at 0 and ends at 1', () => {
    for (const type of [
      'Linear',
      'Smooth',
      'Falling',
      undefined,
      ...[1, 2, 3, 4, 5].flatMap((n) => [`Bend${n}`, `Bounce${n}`]),
    ]) {
      expect(curveFor(type)(0)).toBeCloseTo(0)
      expect(curveFor(type)(1)).toBeCloseTo(1)
    }
  })

  it('never goes past the end with a curve that is not measured in KaraFun', () => {
    for (const type of ['Falling', 'FallingBouncing', 'Bend2', 'Bend4', 'Unknown'])
      for (let t = 0; t <= 1; t += 0.01) expect(curveFor(type)(t)).toBeLessThanOrEqual(1)
  })

  it('goes straight ahead with Linear and Smooth', () => {
    expect(curveFor('Linear')(0.3)).toBe(0.3)
    expect(curveFor('Smooth')(0.5)).toBeCloseTo(0.5)
    expect(turns('Linear')).toEqual([])
    expect(turns('Smooth')).toEqual([])
  })

  it('swings back once with Bend1, and more often with a higher number', () => {
    const [up, down, ...more] = turns('Bend1')
    expect(more).toEqual([])
    expect(up![1]).toBeCloseTo(0.55, 1)
    expect(down![1]).toBeCloseTo(0.45, 1)
    const count = [1, 2, 3, 4, 5].map((n) => turns(`Bend${n}`).length)
    expect(count).toEqual([...count].sort((a, b) => a - b))
  })

  it('bounces as many times as Bounce says, past the end the last time', () => {
    for (const n of [1, 2, 3, 4, 5]) expect(turns(`Bounce${n}`)).toHaveLength(2 * n - 1)
    expect(Math.max(...turns('Bounce3').map(([, done]) => done))).toBeCloseTo(1.18, 1)
  })
})

describe('easingFor', () => {
  it('maps KaraFun TransType names to CSS easings', () => {
    expect(easingFor('Linear')).toBe('linear')
    expect(easingFor('Smooth')).toMatch(/cubic-bezier/)
    expect(easingFor('Bounce3')).toMatch(/^linear\(0, .*, 1\)$/)
    expect(easingFor('FallingBouncing')).toMatch(/cubic-bezier/)
    expect(easingFor('Bend5')).toMatch(/^linear\(0, .*, 1\)$/)
    expect(easingFor(undefined)).toBe(easingFor('Smooth'))
  })
})
