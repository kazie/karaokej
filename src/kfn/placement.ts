import { indexAt, lineMotion, LYRIC_STEP, scrollSpeed, type Keyframe } from './effects'
import { flightOf, type LineFlight } from './flight'
import type { LyricsStyle } from './parseSongIni'
import type { LyricsTrack } from './song'
import { lineWindows, sungFrom, sungLines, type ShowWindow, type TimedLine, type Timeline } from './timeline'
import type { MotionMode, ScrollingMode, SingersMode } from '../shared/protocol'

/**
 * Where lyrics are: {@link layOutTracks} decides that for all singers of a song.
 *
 * As in KaraFun, they share one column that moves at a steady speed, however
 * fast the song is, and time decides where a line is: it passes the middle at
 * the average time of its syllables. Places are then in seconds of that steady
 * scrolling. Lyrics that move line by line, and those of a singer with a part
 * of the screen to themselves, are in rows instead: see {@link buildRows}.
 */

/** How far lyrics scroll per second at the usual speed, in % of the screen's height. */
export const SCROLL_SPEED = 6.7

/** How far from the middle a line can be and still be on screen, in seconds of scrolling. */
export const REACH = 4.8
/** A line comes in at least this long (seconds of scrolling) before it is sung. */
const READ_S = 0.8

/** How far the edges of the screen are from the middle, less some room for the line itself. */
const EDGE = 6.5

/** Lines further apart than this (seconds) don't make the column hurry. */
const CROWD_S = 2
/** The most a crowded column hurries, and the furthest a line is moved to make room. More than that, and lines overlap. */
const MAX_HURRY = 3
const MAX_NUDGE_S = 1.5

/** How long the column scrolls on before and after its lyrics. */
const FAR_MS = 3_600_000

/** A track in the column. */
export interface ColumnTrack {
  timeline: Timeline
  /** Which half of the screen its lines keep to; lines on different halves can be side by side. */
  side: 'left' | 'right' | 'both'
  /** How far up the song moves its lines, in seconds of scrolling. */
  lift: number
  /** Room each line needs, in seconds of scrolling. */
  room: number
  /** How fast it scrolls from each moment on, in order; 1 is the usual speed. The fastest track sets the pace. */
  speeds: readonly { fromMs: number; speed: number }[]
}

/** A moment on the way of the scrolling column: at `atMs`, `place` is in the middle. */
export interface ScrollPoint {
  atMs: number
  place: number
}

export interface Column {
  /** Each line's place, by track and line index. Blank lines are never drawn, so theirs is 0. */
  places: number[][]
  path: ScrollPoint[]
}

interface Item extends Omit<ColumnTrack, 'timeline' | 'speeds'> {
  track: number
  line: TimedLine
}

/** When a line passes the middle of the column: the average of when its syllables are sung. */
function middleMs(line: TimedLine): number {
  const { syllables } = line
  if (!syllables.length) return line.start
  return syllables.reduce((sum, syl) => sum + sungFrom(line, syl), 0) / syllables.length
}

/** The sung lines of all tracks in the order they pass the middle. */
const inOrder = (timelines: readonly Timeline[]) =>
  sungLines(timelines).sort((a, b) => middleMs(a.line) - middleMs(b.line))

const meet = (a: Pick<Item, 'side'>, b: Pick<Item, 'side'>) =>
  a.side === b.side || a.side === 'both' || b.side === 'both'

/** How far below and above the middle a line can be while it is sung, so that it is on screen where it is drawn. */
function inView(lift: number) {
  // Lyrics that the song moves off the screen stay there.
  const moved = Math.abs(lift) < EDGE ? lift : 0
  return { below: Math.min(REACH - READ_S, EDGE + moved), above: Math.min(REACH, EDGE - moved) }
}

/** When the last word of a line is sung. */
const lastWordMs = (line: TimedLine) => sungFrom(line, line.syllables.at(-1)!)

/**
 * The column's way: at the speed the song asks for, but faster while more lines
 * come than there is room for, and slower while a line is sung that would
 * otherwise leave the screen before its last word.
 */
function scrollPath(items: readonly Item[], tracks: readonly ColumnTrack[]): ScrollPoint[] {
  const load = { left: 0, right: 0 }
  const speeds = tracks.map((t) => t.speeds[0]?.speed ?? 1)
  const limits: number[] = []
  const near = CROWD_S * 1000
  const crowd = (atMs: number, side: Item['side'], room: number) => ({
    atMs,
    apply() {
      if (side !== 'right') load.left += room
      if (side !== 'left') load.right += room
    },
  })
  const changes = [
    ...items.flatMap(({ side, lift, room, line }) => {
      const at = middleMs(line) - lift * 1000
      return [crowd(at - near, side, room), crowd(at + near, side, -room)]
    }),
    ...items.flatMap(({ lift, line }) => {
      const { below, above } = inView(lift)
      const limit = ((below + above) * 1000) / (lastWordMs(line) - line.start)
      if (limit >= MAX_HURRY) return []
      return [
        { atMs: line.start, apply: () => void limits.push(limit) },
        { atMs: lastWordMs(line), apply: () => void limits.splice(limits.indexOf(limit), 1) },
      ]
    }),
    ...tracks.flatMap((t, i) =>
      t.speeds.map(({ fromMs, speed }) => ({ atMs: fromMs, apply: () => void (speeds[i] = speed) })),
    ),
  ].sort((a, b) => a.atMs - b.atMs)

  const first = (changes[0]?.atMs ?? 0) - FAR_MS
  const path: ScrollPoint[] = [{ atMs: first, place: first / 1000 }]
  const moveOn = (atMs: number) => {
    const from = path.at(-1)!
    if (atMs === from.atMs) return
    const crowded = Math.min(MAX_HURRY, Math.max(load.left, load.right) / (2 * CROWD_S))
    const speed = Math.min(Math.max(crowded, ...speeds), ...limits)
    path.push({ atMs, place: from.place + ((atMs - from.atMs) / 1000) * speed })
  }
  for (const { atMs, apply } of changes) {
    moveOn(atMs)
    apply()
  }
  moveOn((changes.at(-1)?.atMs ?? 0) + FAR_MS)
  return path
}

/** What is in the middle at `timeMs`. Two points at the same moment make a jump. */
export function scrollPosition(path: readonly ScrollPoint[], timeMs: number): number {
  // The first point after `timeMs`. This runs in every frame, for each singer.
  let i = 0
  for (let end = path.length; i < end;) {
    const half = (i + end) >> 1
    if (path[half]!.atMs > timeMs) end = half
    else i = half + 1
  }
  const from = path[i - 1]
  const to = path[i]
  if (from && to) return from.place + ((to.place - from.place) * (timeMs - from.atMs)) / (to.atMs - from.atMs)
  // Before the first point or after the last one.
  return (to ?? from)?.place ?? 0
}

/**
 * Moves lines that would cover each other apart, just enough. Moving only the
 * later ones, or only the earlier ones, makes room too; halfway between those
 * two does as well, and shares the move between the lines.
 */
function makeRoom(items: readonly (Item & { place: number })[]): number[] {
  const places = items.map((item) => item.place)
  const later = [...places]
  const earlier = [...places]
  const gap = (a: Item, b: Item) => (a.room + b.room) / 2
  const reach = 2 * MAX_NUDGE_S + Math.max(0, ...items.map((item) => item.room))
  items.forEach((item, i) => {
    for (let j = i - 1; j >= 0 && places[i]! - places[j]! < reach; j--)
      if (meet(item, items[j]!)) later[i] = Math.max(later[i]!, later[j]! + gap(item, items[j]!))
  })
  for (let i = items.length - 1; i >= 0; i--)
    for (let j = i + 1; j < items.length && places[j]! - places[i]! < reach; j++)
      if (meet(items[i]!, items[j]!))
        earlier[i] = Math.min(earlier[i]!, earlier[j]! - gap(items[i]!, items[j]!))
  return places.map((place, i) => {
    const nudge = (later[i]! + earlier[i]!) / 2 - place
    return place + Math.max(-MAX_NUDGE_S, Math.min(MAX_NUDGE_S, nudge))
  })
}

/** A place for each line, by track and line index. */
const noPlaces = (timelines: readonly Timeline[]) => timelines.map((t) => t.lines.map(() => 0))

/**
 * Where a line goes: in the middle at {@link middleMs}. A line that takes very
 * long to sing is moved, so that it is on screen for its first and last word.
 */
function placeOf({ line, lift }: Item, path: readonly ScrollPoint[]): number {
  const { below, above } = inView(lift)
  const lowest = scrollPosition(path, line.start) + below
  const highest = scrollPosition(path, lastWordMs(line)) - above
  return Math.max(highest, Math.min(lowest, scrollPosition(path, middleMs(line))))
}

/** The column of smoothly scrolling lyrics. Compute once per song and look up with {@link scrollPosition}. */
export function buildColumn(tracks: readonly ColumnTrack[]): Column {
  const timelines = tracks.map((t) => t.timeline)
  const sung = inOrder(timelines).map(({ track, line }): Item => {
    const { side, lift, room } = tracks[track]!
    return { side, lift, room, track, line }
  })
  const path = scrollPath(sung, tracks)
  // Lines meet where they are drawn, so lifted ones meet those above them.
  const drawn = sung
    .map((item) => ({ ...item, place: placeOf(item, path) - item.lift }))
    .sort((a, b) => a.place - b.place)
  const moved = makeRoom(drawn)
  const places = noPlaces(timelines)
  drawn.forEach(({ track, line, lift }, i) => (places[track]![line.index] = moved[i]! + lift))
  return { places, path }
}

/**
 * The column of lyrics that fly. Every line has the same flight, at a time of
 * its own, so none makes room for another, or waits for its last word.
 */
export function flightColumn(track: ColumnTrack): Column {
  const path = scrollPath([], [track])
  return { places: [track.timeline.lines.map((line) => scrollPosition(path, middleMs(line)))], path }
}

/** How long (seconds) a line in a spot of its own shows before and after the middle of its singing. */
const SPOT_S = 2.4

/** When each line shows that stands still in a spot the song gives it. The lines take turns there. */
export function spotWindows(timeline: Timeline, speed: number): ShowWindow[] {
  const around = (SPOT_S * 1000) / speed
  const windows = timeline.lines.map((line) => {
    const middle = middleMs(line)
    return { showFrom: Math.min(line.start, middle - around), hideAfter: Math.max(line.end, middle + around) }
  })
  const sung = sungLines([timeline]).map(({ line }) => line)
  sung.slice(1).forEach((line, i) => {
    const before = sung[i]!
    const window = windows[line.index]!
    // A line waits until the one before it is sung, and then takes its place.
    window.showFrom = Math.max(window.showFrom, Math.min(before.end, line.start))
    windows[before.index]!.hideAfter = Math.min(windows[before.index]!.hideAfter, window.showFrom)
  })
  return windows
}

/** Lyrics that move a whole line at a time: a row for each line, of all singers together. */
export interface Rows {
  /** Each line's row, by track and line index. */
  places: number[][]
  /** The rows with lyrics and when they are sung, in order. */
  sung: { row: number; startMs: number; endMs: number }[]
}

/** The rows of lyrics that move line by line. A singer alone also keeps the blank lines between verses. */
export function buildRows(timelines: readonly Timeline[]): Rows {
  const alone = timelines.length === 1
  const places = noPlaces(timelines)
  const sung = (alone ? sungLines : inOrder)(timelines).map(({ track, line }, n) => {
    const row = alone ? line.index : n
    places[track]![line.index] = row
    return { row, startMs: line.start, endMs: line.end }
  })
  return { places, sung }
}

/** How rows step: each stays in the middle until it is sung, and the last one after that. */
export function stepPath({ sung }: Rows): ScrollPoint[] {
  const path: ScrollPoint[] = []
  let from = 0
  for (const { row, endMs } of sung) {
    // Sync marks can be out of order; the lyrics never turn back for that.
    if (endMs <= from) continue
    path.push({ atMs: from, place: row }, { atMs: endMs, place: row })
    from = endMs
  }
  const last = sung.at(-1)
  if (last) path.push({ atMs: from, place: last.row })
  return path
}

/**
 * How rows glide. As a line starts, the middle is halfway between it and the
 * line sung before it, also past a blank line, so neither is far off. The
 * lyrics glide until the next line starts, so a pause slows them down.
 */
export function rowPath({ sung }: Rows): ScrollPoint[] {
  const path: ScrollPoint[] = []
  const add = (atMs: number, place: number) => {
    // Sync marks can be out of order; the lyrics never turn back for that.
    if (atMs > (path.at(-1)?.atMs ?? -Infinity)) path.push({ atMs, place })
  }
  sung.forEach(({ row, startMs }, i) => add(startMs, ((sung[i - 1]?.row ?? row - 1) + row) / 2))
  const last = sung.at(-1)
  if (last) add(last.endMs, last.row + 0.5)
  return path
}

/** The room's settings that decide where lyrics are. */
export interface LayoutOptions {
  singers: SingersMode
  scrolling: ScrollingMode
  motion: MotionMode
  /** Font height in % of the screen's height per KaraFun font point. */
  fontScale: number
  /** Show a verse this long (ms) before it is sung; 0 shows the lyrics all the time. */
  leadInMs: number
}

/** Where the lines of a track are, and when they show. */
export interface TrackLayout {
  /** What places count in: seconds of scrolling, or rows of lines. */
  unit: 'seconds' | 'rows'
  /** Each line's place, by line index. */
  places: number[]
  /** What is in the middle when: see {@link scrollPosition}. */
  path: ScrollPoint[]
  /** When each line is on screen, by line index. */
  windows: ShowWindow[]
  /** How its lines fly, if they do; places are then the time of each line's flight. */
  flight: LineFlight | undefined
  /** `Still` lines take turns in one spot, instead of standing in pages. */
  spot: boolean
  /** The song's vertical offset counts. Singers who share rows can't be at different heights. */
  raised: boolean
  /** Font size (KaraFun points) that rows have room for: the largest of the singers who share them. */
  rowSize: number
}

/** Height of a line's letters with their outline, in em. */
const DRAWN_LINE_EM = 1.15

/** A track's values from the start of the song on; one set at the very start replaces the usual one. */
const fromStart = <T>(frames: readonly Keyframe<T>[]) => frames.slice(Math.max(0, indexAt(frames, 0)))

/** The half of the screen that a track keeps to. Text is aligned to the middle, so right-aligned text is on the left. */
function sideOf(alignment: LyricsStyle['alignment'], x: number): ColumnTrack['side'] {
  if (alignment === 'right' && x <= 0) return 'left'
  if (alignment === 'left' && x >= 0) return 'right'
  return 'both'
}

/** What the song says about where a track is. Songs that move a track do so for effect, so its first offset counts. */
function placing({ effects, style }: LyricsTrack, mode: MotionMode) {
  const trajectory = fromStart(effects.trajectory)
  const motions = trajectory.map((f) => lineMotion(f.value, mode))
  const motion = motions.find((m) => m !== 'still') ?? 'still'
  // A flight can't turn into scrolling halfway, so lyrics fly all the time or not at all.
  const wanted = trajectory.map((f) => flightOf(f.value, mode))
  const flight = wanted.every((f) => f === wanted[0]) ? wanted[0] : undefined
  const x = fromStart(effects.offsetX)[0]?.value ?? 0
  const y = fromStart(effects.offsetY)[0]?.value ?? 0
  /** Its still lines take turns in a spot of their own. */
  const spot = motion === 'still' && (x !== 0 || y !== 0)
  /** Its still lines stand in the middle, in the way of everyone else's. */
  const blocks = motions.includes('still') && !spot
  return { trajectory, motion, flight, x, y, side: sideOf(style.alignment, x), spot, blocks }
}

/** Whether two tracks would be drawn over each other: in the same spot, or scrolling through each other. Those that fly are meant to. */
function collide(a: ReturnType<typeof placing>, b: ReturnType<typeof placing>, lineHeight: number): boolean {
  if (a.flight || b.flight) return false
  if (a.spot && b.spot) return a.x === b.x && Math.abs(a.y - b.y) * LYRIC_STEP.y < lineHeight
  return !a.spot && !b.spot && a.motion !== b.motion && meet(a, b)
}

/**
 * Lays out all singers of a song. They share the screen, unless the room wants
 * them `apart` or the song would have them cover each other. With `overlap`,
 * only lyrics that stand in the middle still split it. Compute once per song and
 * settings.
 */
export function layOutTracks(
  tracks: readonly LyricsTrack[],
  { singers, scrolling, motion: mode, fontScale, leadInMs }: LayoutOptions,
): { apart: boolean; tracks: TrackLayout[] } {
  const placings = tracks.map((t) => placing(t, mode))
  const lineHeights = tracks.map((t) => t.style.fontSize * fontScale * DRAWN_LINE_EM)
  const lineHeight = Math.max(...lineHeights)
  const covers = placings.some(
    (a, i) =>
      a.blocks || (singers !== 'overlap' && placings.slice(0, i).some((b) => collide(a, b, lineHeight))),
  )
  const apart = tracks.length > 1 && (singers === 'apart' || covers)
  const smooth = scrolling === 'smooth'
  const flights = placings.map(({ flight }) => (apart ? undefined : flight))

  const columnTrack = (i: number): ColumnTrack => {
    const { trajectory, motion, side, y } = placings[i]!
    const up = (y * LYRIC_STEP.y) / SCROLL_SPEED
    return {
      timeline: tracks[i]!.timeline,
      side,
      // Lyrics that scroll down have their next line above.
      lift: motion === 'down' ? -up : up,
      room: lineHeights[i]! / SCROLL_SPEED,
      speeds: trajectory.map(({ startMs, value }) => ({
        fromMs: startMs,
        speed: flights[i] ? value.speed : scrollSpeed(value),
      })),
    }
  }

  const layouts: TrackLayout[] = []
  // Tracks that move the same way share a column. `Still` ones and those that fly don't move with the others.
  const columns = placings.map(({ motion }, i) => (apart || motion === 'still' || flights[i] ? i : motion))
  for (const column of new Set(columns)) {
    const group = tracks.flatMap((_, i) => (columns[i] === column ? [i] : []))
    const timelines = group.map((i) => tracks[i]!.timeline)
    const rowSize = Math.max(...group.map((i) => tracks[i]!.style.fontSize))
    const windows = lineWindows(timelines, leadInMs)
    const flight = flights[group[0]!]
    const unit = (smooth && !apart) || flight ? 'seconds' : 'rows'
    let laidOut: Column
    if (flight) laidOut = flightColumn(columnTrack(group[0]!))
    else if (unit === 'seconds') laidOut = buildColumn(group.map(columnTrack))
    else {
      const rows = buildRows(timelines)
      laidOut = { places: rows.places, path: smooth ? rowPath(rows) : stepPath(rows) }
    }
    group.forEach((i, n) => {
      const spot = placings[i]!.spot && !apart
      layouts[i] = {
        unit,
        places: laidOut.places[n]!,
        path: laidOut.path,
        windows: spot
          ? spotWindows(timelines[n]!, placings[i]!.trajectory[0]?.value.speed ?? 1)
          : windows[n]!,
        flight,
        spot,
        raised: unit === 'seconds' || group.length === 1,
        rowSize,
      }
    })
  }
  return { apart, tracks: layouts }
}
