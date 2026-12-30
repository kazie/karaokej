import { describe, expect, it } from 'vitest'
import {
  buildColumn,
  buildRows,
  layOutTracks,
  rowPath,
  scrollPosition,
  REACH,
  SCROLL_SPEED,
  spotWindows,
  stepPath,
  type ColumnTrack,
  type LayoutOptions,
  type ScrollPoint,
} from '../src/kfn/placement'
import { still } from '../src/kfn/effects'
import type { LyricsTrack } from '../src/kfn/song'
import { buildTimeline } from '../src/kfn/timeline'

/** Lines of one syllable each, sung at the given seconds. */
const lines = (...seconds: number[]) =>
  buildTimeline({ texts: seconds.map((_, i) => `line${i}`), syncs: seconds.map((s) => s * 100) })
const track = (timeline = lines(), more: Partial<ColumnTrack> = {}): ColumnTrack => ({
  timeline,
  side: 'both',
  lift: 0,
  room: 1,
  speeds: [{ fromMs: 0, speed: 1 }],
  ...more,
})
/** How far below the middle a line is, in seconds of scrolling. */
const below = (tracks: ColumnTrack[], t: number, line: number, atS: number) => {
  const { places, path } = buildColumn(tracks)
  return places[t]![line]! - scrollPosition(path, atS * 1000)
}
/** How far the column scrolls in the second after `s`. */
const speedAt = (path: readonly ScrollPoint[], s: number) =>
  scrollPosition(path, (s + 1) * 1000) - scrollPosition(path, s * 1000)

describe('buildColumn', () => {
  it('puts a line in the middle at the average time of its syllables', () => {
    const timeline = buildTimeline({ texts: ['a/b/c', 'd'], syncs: [1000, 1100, 1500, 3000] })
    expect(below([track(timeline)], 0, 0, 12)).toBeCloseTo(0)
    expect(below([track(timeline)], 0, 1, 30)).toBeCloseTo(0)
  })

  it('scrolls at the same speed before, during and after the lyrics', () => {
    const { path } = buildColumn([track(lines(10, 14, 30))])
    for (const s of [0, 5, 12, 20, 29, 60]) expect(speedAt(path, s)).toBeCloseTo(1)
    expect(SCROLL_SPEED).toBe(6.7)
  })

  it('scrolls at the speed the song asks for, also when that changes', () => {
    const speeds = [
      { fromMs: 0, speed: 0.5 },
      { fromMs: 20_000, speed: 1.5 },
    ]
    const tracks = [
      track(lines(10, 30), { speeds }),
      track(lines(20), { speeds: [{ fromMs: 0, speed: 0.4 }] }),
    ]
    const { path } = buildColumn(tracks)
    expect([0, 18, 20, 40].map((s) => speedAt(path, s).toFixed(2))).toEqual(['0.50', '0.50', '1.50', '1.50'])
    expect(below(tracks, 0, 1, 30)).toBeCloseTo(0)
  })

  it('keeps a long line on screen from its first word to its last', () => {
    const long = (...syncs: number[]) =>
      track(buildTimeline({ texts: ['a/b/c/d'], syncs: syncs.map((s) => s * 100) }))
    expect(below([long(10, 16.5, 17, 17.5)], 0, 0, 10)).toBeLessThan(REACH)
    expect(below([long(10, 11, 12, 18.5)], 0, 0, 18.5)).toBeCloseTo(-REACH)
  })

  it('slows down for a long line, also when others sing quickly meanwhile', () => {
    const long = track(buildTimeline({ texts: ['a/b/c'], syncs: [1000, 1400, 1800] }))
    const quick = track(lines(...Array.from({ length: 16 }, (_, i) => 10 + i / 2)))
    for (const tracks of [[long], [long, quick]]) {
      expect(below(tracks, 0, 0, 10)).toBeLessThan(6.5)
      expect(below(tracks, 0, 0, 18)).toBeGreaterThan(-6.5)
    }
    const { path } = buildColumn([track(buildTimeline({ texts: ['a/b/c'], syncs: [1000, 1800, 2600] }))])
    expect([5, 15, 30].map((s) => speedAt(path, s).toFixed(2))).toEqual(['1.00', '0.55', '1.00'])
  })

  it('keeps a lowered line above the edge of the screen while it is sung', () => {
    const lowered = track(buildTimeline({ texts: ['a/b/c'], syncs: [1000, 1300, 1600] }), { lift: -4.5 })
    expect(below([lowered], 0, 0, 10) + 4.5).toBeCloseTo(6.5)
  })

  it('places the lines of all singers by when they are sung', () => {
    const tracks = [track(lines(10, 20)), track(lines(15))]
    expect(below(tracks, 1, 0, 10)).toBeCloseTo(5)
    expect(below(tracks, 0, 1, 10)).toBeCloseTo(10)
  })

  it('moves lines that would cover each other apart, by the same amount', () => {
    const tracks = [track(lines(10)), track(lines(10.5))]
    expect(below(tracks, 0, 0, 10)).toBeCloseTo(-0.25)
    expect(below(tracks, 1, 0, 10)).toBeCloseTo(0.75)
  })

  it('leaves lines that are side by side where they are', () => {
    const tracks = [track(lines(10), { side: 'left' }), track(lines(10), { side: 'right' })]
    expect([0, 1].map((t) => below(tracks, t, 0, 10))).toEqual([0, 0])
  })

  it('makes room for lifted lines where they are drawn', () => {
    const lifted = (atS: number) => [track(lines(10)), track(lines(atS), { lift: 3 })]
    expect(below(lifted(10), 0, 0, 10)).toBeCloseTo(0) // three seconds above the other line
    expect(below(lifted(13), 0, 0, 10)).toBeCloseTo(-0.5) // on top of it
    expect(below(lifted(13), 1, 0, 10) - 3).toBeCloseTo(0.5)
  })

  it('hurries while more lines come than there is room for, and keeps them near their place', () => {
    const quick = Array.from({ length: 200 }, (_, i) => 10 + i / 2)
    const tracks = [track(lines(...quick, 200))]
    const { places, path } = buildColumn(tracks)
    expect(speedAt(path, 50)).toBeCloseTo(2)
    expect(speedAt(path, 150)).toBeCloseTo(1)
    quick.forEach((s, i) => expect(Math.abs(below(tracks, 0, i, s))).toBeLessThanOrEqual(1.5))
    for (let i = 21; i < 180; i++) expect(places[0]![i]! - places[0]![i - 1]!).toBeCloseTo(1)
  })

  it('has a limit to how much it hurries', () => {
    const { path } = buildColumn([track(lines(...Array.from({ length: 200 }, (_, i) => 10 + i / 20)))])
    expect(speedAt(path, 15)).toBeCloseTo(3)
  })

  it('works without any lyrics', () => {
    const { places, path } = buildColumn([track()])
    expect(places).toEqual([[]])
    expect(scrollPosition(path, 5000)).toBeCloseTo(5)
  })
})

describe('spotWindows', () => {
  it('shows a line around the time it is sung, shorter when the song is quicker', () => {
    expect(spotWindows(lines(10), 1)).toEqual([{ showFrom: 7600, hideAfter: 12_400 }])
    expect(spotWindows(lines(10), 4)).toEqual([{ showFrom: 9400, hideAfter: 11_500 }]) // until it is sung
  })

  it('lets lines take turns: each waits until the one before it is sung, and then takes its place', () => {
    expect(spotWindows(lines(10, 12, 30), 1)).toEqual([
      { showFrom: 7600, hideAfter: 11_500 },
      { showFrom: 11_500, hideAfter: 14_400 },
      { showFrom: 27_600, hideAfter: 32_400 },
    ])
  })
})

describe('buildRows / stepPath', () => {
  it('keeps the blank lines of a singer alone', () => {
    const rows = buildRows([buildTimeline({ texts: ['a', '', 'b'], syncs: [100, 300] })])
    expect([rows.places[0]![0], rows.places[0]![2]]).toEqual([0, 2])
    expect([0, 1500, 2600, 99_000].map((ms) => scrollPosition(stepPath(rows), ms))).toEqual([0, 0, 2, 2])
  })

  it('steps past lines that are marked out of order, and rests at the last one', () => {
    const rows = buildRows([buildTimeline({ texts: ['a', 'b', 'c', 'd'], syncs: [100, 900, 300, 500] })])
    const at = (ms: number) => scrollPosition(stepPath(rows), ms)
    let last = 0
    for (let ms = 0; ms < 20_000; ms += 50) {
      expect(at(ms)).toBeGreaterThanOrEqual(last)
      last = at(ms)
    }
    expect(last).toBe(3)
  })

  it('gives each line of several singers its own row, in the order they are sung', () => {
    const rows = buildRows([lines(1, 5), lines(3, 5)])
    expect(rows.places).toEqual([
      [0, 2],
      [1, 3],
    ])
    expect([0, 3000, 5000].map((ms) => scrollPosition(stepPath(rows), ms))).toEqual([0, 1, 2])
  })

  it('works without any lyrics', () => {
    expect(scrollPosition(stepPath(buildRows([lines()])), 0)).toBe(0)
  })
})

describe('rowPath', () => {
  const at = (texts: string[], syncs: number[]) => {
    const path = rowPath(buildRows([buildTimeline({ texts, syncs })]))
    return (ms: number) => scrollPosition(path, ms)
  }

  it('glides half a line past each line while it is sung, and slowly through a pause', () => {
    const position = at(['a', 'b', '', 'c'], [100, 300, 1100])
    expect(position(0)).toBe(-0.5) // waits for the first line
    expect([1000, 2000, 3000].map(position)).toEqual([-0.5, 0, 0.5])
    expect([7000, 11_000].map(position)).toEqual([1.25, 2]) // 8 s from "b" to "c"
    expect(position(99_000)).toBe(3.5) // rests after the last line
  })

  it('stays within a line of the line being sung, however many blank lines there are', () => {
    const position = at(['a', '', '', '', 'b'], [100, 300])
    expect(position(3000)).toBe(1) // "a" is one line past the centre, and "b" one line before it
  })

  it('keeps going when a line is marked far too late', () => {
    const position = at(['a', 'b', 'c', 'd', 'e'], [100, 300, 90_000, 700, 900])
    expect([1000, 3000, 7000, 9000].map(position)).toEqual([-0.5, 0.5, 1.5, 3.5])
  })

  it('never jumps or turns back, even when sync marks are out of order', () => {
    const position = at(['a', 'b', 'c', 'd'], [100, 400, 300, 600])
    for (let ms = 0; ms < 9000; ms += 10) {
      const step = position(ms + 10) - position(ms)
      expect(step).toBeGreaterThanOrEqual(0)
      expect(step).toBeLessThan(0.05)
    }
  })

  it('stays put without any lyrics', () => {
    expect(at([], [])(1000)).toBe(0)
  })
})

describe('layOutTracks', () => {
  const settings: LayoutOptions = {
    singers: 'together',
    scrolling: 'smooth',
    motion: 'song',
    fontScale: 0.3,
    leadInMs: 0,
  }
  /** A singer whose lines are sung at `at` (seconds), placed and moving as the song says. */
  const singer = ({
    at = [10],
    trajectory = 'PlainBottomToTop',
    speed = 1,
    x = 0,
    y = 0,
    alignment = 'center' as LyricsTrack['style']['alignment'],
    fontSize = 24,
  } = {}) => {
    const effects = { trajectory: still({ name: trajectory, speed }), offsetX: still(x), offsetY: still(y) }
    return { timeline: lines(...at), style: { alignment, fontSize }, effects } as unknown as LyricsTrack
  }
  const layOut = (tracks: LyricsTrack[], more: Partial<LayoutOptions> = {}) =>
    layOutTracks(tracks, { ...settings, ...more })
  /** A frame that comes into effect at `startMs`, for a song that changes something. */
  const from = <T>(startMs: number, value: T) => ({ ...still(value)[0]!, startMs })

  it('lets all singers share one column, or gives each their own', () => {
    const tracks = [singer(), singer({ at: [15] })]
    const together = layOut(tracks)
    expect(together.apart).toBe(false)
    expect(together.tracks.map((t) => t.unit)).toEqual(['seconds', 'seconds'])
    expect(together.tracks[0]!.path).toBe(together.tracks[1]!.path)

    const apart = layOut(tracks, { singers: 'apart' })
    expect(apart.apart).toBe(true)
    expect(apart.tracks.map((t) => t.unit)).toEqual(['rows', 'rows'])
    expect(apart.tracks.map((t) => t.places)).toEqual([[0], [0]])
  })

  it('never splits the screen for a singer alone', () => {
    expect(layOut([singer({ trajectory: 'Still' })], { singers: 'apart' }).apart).toBe(false)
  })

  it('puts still lyrics with an offset in a spot, and gives others a part of the screen', () => {
    const spot = layOut([singer(), singer({ trajectory: 'Still', speed: 2, y: 20 })])
    expect(spot.apart).toBe(false)
    expect(spot.tracks.map((t) => t.spot)).toEqual([false, true])
    expect(spot.tracks[1]!.windows).toEqual([{ showFrom: 8800, hideAfter: 11_500 }])

    const inTheWay = layOut([singer(), singer({ trajectory: 'Still' })])
    expect(inTheWay.apart).toBe(true)
    expect(inTheWay.tracks.map((t) => t.spot)).toEqual([false, false])
    expect(layOut([singer(), singer({ trajectory: 'Still' })], { motion: 'up' }).apart).toBe(false)
  })

  it('gives singers a part each when they would cover each other, unless they may overlap', () => {
    const crossing = [singer(), singer({ trajectory: 'PlainTopToBottom' })]
    const spots = (y: number) => [singer({ trajectory: 'Still', y: 20 }), singer({ trajectory: 'Still', y })]
    for (const tracks of [crossing, spots(21)]) {
      expect(layOut(tracks).apart).toBe(true)
      expect(layOut(tracks, { singers: 'overlap' }).apart).toBe(false)
    }
    expect(layOut(spots(-20)).apart).toBe(false)
    // Each scrolls as if alone, so both are in the middle when they are sung.
    const alone = crossing.map((track) => layOut([track]).tracks[0])
    expect(layOut(crossing, { singers: 'overlap' }).tracks).toEqual(alone)
  })

  it('lets lines fly at a time of their own, over everyone else, unless all lyrics scroll up', () => {
    const quick = [10, 10.2, 10.4, 10.6]
    const tracks = [singer({ at: quick }), singer({ at: quick, trajectory: 'CrazyCircles', speed: 2 })]
    for (const scrolling of ['smooth', 'lines'] as const) {
      const { apart, tracks: layouts } = layOut(tracks, { scrolling })
      expect(apart).toBe(false)
      const { unit, flight, places, path } = layouts[1]!
      expect([unit, flight]).toEqual(['seconds', 'CrazyCircles'])
      // Twice as fast, and none makes room for another.
      quick.forEach((at, i) => expect(places[i]! - scrollPosition(path, 10_000)).toBeCloseTo((at - 10) * 2))
    }

    const up = layOut(tracks, { motion: 'up' }).tracks
    expect(up[0]!.path).toBe(up[1]!.path)
    const apart = layOut(tracks, { singers: 'apart' }).tracks
    expect(apart.map(({ unit, flight }) => [unit, flight])).toEqual([
      ['rows', undefined],
      ['rows', undefined],
    ])
  })

  it('lets lines fly all the time or not at all', () => {
    const changes = (name: string, speed: number) => {
      const track = singer({ at: [10, 10.2, 30], trajectory: 'CrazyCircles' })
      track.effects.trajectory.push(from(20_000, { name, speed }))
      return layOut([track]).tracks[0]!
    }
    const faster = changes('CrazyCircles', 3)
    expect(faster.flight).toBe('CrazyCircles')
    expect(speedAt(faster.path, 15)).toBeCloseTo(1)
    expect(speedAt(faster.path, 25)).toBeCloseTo(3)

    // Scrolling lines make room for each other.
    const scrolls = changes('PlainBottomToTop', 1)
    expect(scrolls.flight).toBeUndefined()
    expect(scrolls.places[1]! - scrolls.places[0]!).toBeGreaterThan(0.5)
  })

  it('keeps the height of singers who do not share rows', () => {
    const raised = (tracks: LyricsTrack[], scrolling: LayoutOptions['scrolling']) =>
      layOut(tracks, { scrolling }).tracks.map((t) => t.raised)
    expect(raised([singer({ y: 5 })], 'lines')).toEqual([true])
    expect(raised([singer({ y: 5 }), singer()], 'lines')).toEqual([false, false])
    expect(raised([singer({ y: 5 }), singer()], 'smooth')).toEqual([true, true])
  })

  it('always gives singers a part each when one stands still in the middle, even for a while', () => {
    const changes = singer({ y: 20 })
    changes.effects.trajectory.push(from(5000, { name: 'Still', speed: 1 }))
    for (const inTheWay of [changes, singer({ trajectory: 'Still' })])
      for (const singers of ['together', 'overlap'] as const)
        expect(layOut([singer(), inTheWay], { singers }).apart).toBe(true)
  })

  it('uses what the song sets at the very start', () => {
    const track = singer()
    track.effects.trajectory.push(from(0, { name: 'Still', speed: 1 }))
    track.effects.offsetY.push(from(0, 20), from(9000, 0))
    expect(layOut([singer(), track]).tracks[1]!.spot).toBe(true)
  })

  it('makes room for lifted lines, also in lyrics that scroll down', () => {
    // An offset of 10 is 20 % of the screen: about three seconds of scrolling.
    const nudged = (trajectory: string, at: number) => {
      const { places } = layOut([singer({ trajectory }), singer({ trajectory, at: [at], y: 10 })]).tracks[0]!
      return Math.abs(places[0]! - layOut([singer({ trajectory })]).tracks[0]!.places[0]!) > 0.1
    }
    expect([7, 10, 13].map((at) => nudged('PlainBottomToTop', at))).toEqual([false, false, true])
    expect([7, 10, 13].map((at) => nudged('PlainTopToBottom', at))).toEqual([true, false, false])
  })

  it('lets singers on either side of the middle be at the same height', () => {
    const height = (left: number, right: number) => {
      const tracks = [singer({ alignment: 'right', x: left }), singer({ alignment: 'left', x: right })]
      const [a, b] = layOut(tracks).tracks
      return a!.places[0]! - b!.places[0]!
    }
    expect(height(-1, 1)).toBe(0)
    expect(height(5, 1)).not.toBe(0) // moved over the middle
  })

  it('keeps lyrics that scroll up and down in columns of their own', () => {
    const { tracks } = layOut([
      singer({ alignment: 'right' }),
      singer({ alignment: 'left', trajectory: 'PlainTopToBottom' }),
    ])
    expect(tracks[0]!.path).not.toBe(tracks[1]!.path)
    expect(tracks.map((t) => t.places[0])).toEqual([tracks[0]!.places[0], tracks[0]!.places[0]])
  })

  it('makes shared rows as high as the largest singer needs', () => {
    const { tracks } = layOut([singer(), singer({ at: [15], fontSize: 36 })], { scrolling: 'lines' })
    expect(tracks.map((t) => [t.unit, t.rowSize, t.places[0]])).toEqual([
      ['rows', 36, 0],
      ['rows', 36, 1],
    ])
  })
})
