import { describe, expect, it } from 'vitest'
import { flies, flightOf, lineFlight, syllableFlight } from '../src/kfn/flight'

const at = (name: string, ms: number, intensity = 2) => syllableFlight({ name, intensity }, ms)
/** Where a line is on the screen, in % of its size from the middle. */
const onScreen = (...args: Parameters<typeof lineFlight>) => {
  const { x, y, scale } = lineFlight(...args)
  return { x: x * scale, y: y * scale, scale }
}

describe('syllableFlight', () => {
  it('brings a syllable closer, or pushes it away, and back in half a second', () => {
    for (const name of ['JumpOneTime', 'PushOneTime'])
      expect([-1, 0, 500, 5000].map((ms) => at(name, ms))).toEqual(Array(4).fill(undefined))
    expect(at('JumpOneTime', 250)!.scale).toBeGreaterThan(1.15)
    expect(at('PushOneTime', 250)!.scale).toBeLessThan(0.9)
  })

  it('goes further with a higher intensity', () => {
    expect(at('JumpOneTime', 250, 3)!.scale).toBeGreaterThan(at('JumpOneTime', 250, 1)!.scale)
  })

  it('zooms a syllable in until it is past the viewer', () => {
    expect(at('ZoomIn', 100)!.scale).toBeCloseTo(1.21)
    expect(at('ZoomIn', 400)!.scale).toBeCloseTo(3.21)
    expect(at('ZoomIn', 600)!.opacity).toBe(0)
  })

  it('zooms out before it zooms in', () => {
    expect(at('ZoomOutAndIn', 170)!.scale).toBeLessThan(0.9)
    expect(at('ZoomOutAndIn', 350)!.scale).toBeCloseTo(1, 1)
    expect(at('ZoomOutAndIn', 450)!.scale).toBeGreaterThan(1.2)
  })

  it('lets a syllable fall to any side, faster and faster, until it fades out', () => {
    expect(at('MoveBottom', 1000)).toEqual({ leaves: true, x: 0, y: 78, scale: 1, tilt: 1, opacity: 1 })
    expect(at('MoveBottom', 500)!.y).toBeCloseTo(78 / 4)
    expect(at('MoveLeft', 1000)!.x).toBe(-78)
    expect(at('MoveRight', 1000)!.x).toBe(78)
    expect(at('MoveBottomLeft', 1000)).toMatchObject({ x: -78, y: 78 })
    expect(at('MoveLeft', 1775)!.opacity).toBeCloseTo(0.5)
    expect(at('MoveLeft', 60_000)!.opacity).toBe(0)
  })

  it('shoots a syllable down: it tips over, and is gone once it is flat', () => {
    expect(at('Shoot', 200)!.tilt).toBeCloseTo(0.93)
    expect(at('Shoot', 350)!.tilt).toBeLessThan(0.5)
    expect(at('Shoot', 450)!.opacity).toBe(0)
  })

  it('leaves syllables in place for effects that cannot be seen, or that it does not know', () => {
    for (const name of ['LittleShake', 'NoEffect', 'toString', '']) {
      expect(flies({ name, intensity: 1 })).toBe(false)
      expect(at(name, 100)).toBeUndefined()
    }
  })
})

describe('lineFlight', () => {
  it('is only for trajectories that fly, in rooms that let the song decide', () => {
    expect(flightOf({ name: 'CrazyCircles', speed: 2 }, 'song')).toBe('CrazyCircles')
    expect(flightOf({ name: 'CrazyCircles', speed: 2 }, 'up')).toBeUndefined()
    expect(flightOf({ name: 'PlainBottomToTop', speed: 1 }, 'song')).toBeUndefined()
  })

  it('circles into the distance', () => {
    const sizes = [-4, -2, 0, 2, 4].map((s) => onScreen('CrazyCircles', s).scale)
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a))
    expect(sizes[2]).toBe(1)
    // Once around takes 1.9 s, so half a circle later it is on the other side.
    expect(lineFlight('CrazyCircles', Math.PI / 3.32).x).toBeCloseTo(-lineFlight('CrazyCircles', 0).x, 1)
    // It comes from below the screen and leaves over the middle.
    expect(onScreen('CrazyCircles', -4).y).toBeGreaterThan(50)
    expect(onScreen('CrazyCircles', 4).y).toBeLessThan(-10)
  })

  it('comes closer while it moves away from the middle', () => {
    const sizes = [-4, -2, 0, 2, 4].map((s) => onScreen('BackToFront1', s).scale)
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b))
    expect(onScreen('BackToFront1', -2)).toMatchObject({ x: 0, y: expect.closeTo(-0.9, 1) })
    expect(onScreen('BackToFront1', 4).y).toBeLessThan(-30)
  })

  it('never turns inside out, however early or late it is', () => {
    for (const s of [-100, -6, 6, 100])
      for (const flight of ['CrazyCircles', 'BackToFront1'] as const)
        expect(lineFlight(flight, s).scale).toBeGreaterThan(0)
  })
})
