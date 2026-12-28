import type { LyricsEffect } from './parseSongIni'

export interface TimedSyllable {
  /** Display text, including a trailing space when a word ends here. */
  text: string
  /** Milliseconds. */
  start: number
  end: number
}

export interface TimedLine {
  index: number
  /** Empty for a blank (paragraph break) line, one of only `/`, and one without sync marks. */
  syllables: TimedSyllable[]
  start: number
  end: number
}

export interface Timeline {
  lines: TimedLine[]
  warnings: string[]
}

/** Longest wipe for the last syllable of a line before a pause. */
export const MAX_TRAILING_SYLLABLE_MS = 1500

/**
 * Split a KaraFun lyric line into syllables: spaces separate words, `/`
 * separates syllables, and `_` joins words into one syllable (shown as a space).
 * A `/` at the start or end of a word, or next to another `/`, gives an empty
 * syllable with a sync mark of its own. A word that is only `/` is one, not two.
 */
export function splitSyllables(line: string): string[] {
  const words = line.split(' ').filter((w) => w !== '')
  return words.flatMap((word, wi) => {
    const parts = word === '/' ? [''] : word.replaceAll('_', ' ').split('/')
    const last = parts.findLastIndex((p) => p !== '')
    if (wi < words.length - 1 && last >= 0) parts[last] += ' '
    return parts
  })
}

/** Time the lyrics. Text the file has no sync marks for is never sung, so it is left out. */
export function buildTimeline(lyrics: Pick<LyricsEffect, 'texts' | 'syncs'>, globalShiftCs = 0): Timeline {
  const warnings: string[] = []
  const toMs = (cs: number) => (cs + globalShiftCs) * 10
  let next = 0

  const marked = lyrics.texts.map((line) =>
    splitSyllables(line).flatMap((text) => {
      const cs = lyrics.syncs[next++]
      return cs === undefined ? [] : [{ text, start: toMs(cs) }]
    }),
  )

  if (next > lyrics.syncs.length) {
    warnings.push(`Lyrics have ${next} syllables but only ${lyrics.syncs.length} sync marks`)
  } else if (next < lyrics.syncs.length) {
    warnings.push(`Lyrics have ${next} syllables but ${lyrics.syncs.length} sync marks`)
  }

  const isShown = (syl: { text: string }) => syl.text !== ''
  const lines: TimedLine[] = []
  let prevEnd = 0
  marked.forEach((marks, li) => {
    const nextLine = marked.find((m, i) => i > li && m.some(isShown))
    const nextLineStart = nextLine?.find(isShown)?.start ?? Infinity
    const lastShown = marks.findLastIndex(isShown)
    const syllables = marks
      .map(({ text, start }, si): TimedSyllable => {
        const next = marks[si + 1]?.start ?? Infinity
        // The mark of an empty syllable can end a line sooner, but not hold it.
        const until =
          si < lastShown
            ? Math.max(start, next)
            : Math.min(next > start ? next : Infinity, start + MAX_TRAILING_SYLLABLE_MS)
        return { text, start, end: Math.min(until, nextLineStart) }
      })
      .filter(isShown)
    // One blank line is enough of a gap: more of them would only push the next line off the screen.
    if (!syllables.length && lines.at(-1)?.syllables.length === 0) return
    // Blank lines sit between their neighbours in time.
    const end = syllables.at(-1)?.end ?? prevEnd
    // A line marked far too late would otherwise hold up every line after it.
    lines.push({ index: lines.length, syllables, start: Math.min(syllables[0]?.start ?? end, end), end })
    prevEnd = end
  })

  return { lines, warnings }
}

/** Index of the syllable being sung on `line` at `timeMs` (0 before the line starts). */
export function syllableIndexAt(line: TimedLine, timeMs: number): number {
  let i = line.syllables.length - 1
  while (i > 0 && line.syllables[i]!.start > timeMs) i--
  return Math.max(0, i)
}

/** Progress of a syllable at `timeMs`, from 0 (not sung) to 1 (sung). */
export function syllableProgress(syl: TimedSyllable, timeMs: number): number {
  if (timeMs <= syl.start) return 0
  if (timeMs >= syl.end) return 1
  return (timeMs - syl.start) / (syl.end - syl.start)
}

/** When a syllable shows as sung: from its start, but within its line, as sync marks can come far too late or early. */
export const sungFrom = (line: TimedLine, syl: TimedSyllable): number =>
  Math.min(Math.max(syl.start, line.start), line.end)

/** Index of the line being sung, or else the next one to sing (the last line once the song is over). */
export function focusLineIndex(timeline: Timeline, timeMs: number): number {
  let last = 0
  for (const line of timeline.lines) {
    if (!line.syllables.length) continue
    if (line.end > timeMs) return line.index
    last = line.index
  }
  return last
}

/** The lines of all tracks that are sung, track by track. */
export const sungLines = (timelines: readonly Timeline[]): { track: number; line: TimedLine }[] =>
  timelines.flatMap((t, track) => t.lines.filter((l) => l.syllables.length).map((line) => ({ track, line })))

/** Length of the 3-2-1 countdown before a line after a gap. */
const COUNTDOWN_MS = 3000
/** Pauses between lines at least this long count as interludes, which can be skipped. */
const INTERLUDE_MIN_MS = 6000

export interface Gap {
  startMs: number
  /** When singing resumes. */
  endMs: number
}

/**
 * The instrumental gaps of a song: the intro before the first line, and
 * pauses of at least `minMs` between lines. Lines of all
 * tracks count, so a duet only has a gap when nobody sings. Compute once per
 * song and look up with {@link gapAt}.
 */
export function buildGaps(timelines: readonly Timeline[], minMs = INTERLUDE_MIN_MS): Gap[] {
  const sung = sungLines(timelines)
    .map(({ line }) => line)
    .sort((a, b) => a.start - b.start)
  if (!sung.length) return []
  const gaps: Gap[] = [{ startMs: 0, endMs: sung[0]!.start }]
  let end = sung[0]!.end
  for (const line of sung.slice(1)) {
    if (line.start - end >= minMs) gaps.push({ startMs: end, endMs: line.start })
    end = Math.max(end, line.end)
  }
  return gaps
}

/** The gap `timeMs` falls in; the same object for as long as it lasts. */
export function gapAt(gaps: readonly Gap[], timeMs: number): Gap | null {
  return gaps.find((g) => timeMs >= g.startMs && timeMs < g.endMs) ?? null
}

/** When the 3-2-1 countdown before the end of `gap` starts. */
export const countdownStart = (gap: Gap) => gap.endMs - COUNTDOWN_MS

/** When a line is on screen: from a while before its verse is sung until just after. */
export interface ShowWindow {
  showFrom: number
  hideAfter: number
}

/** Pauses shorter than the lead-in plus this keep a verse together, so lines never blink off briefly. */
const MIN_HIDDEN_MS = 1000
/** How long a verse stays up after its last syllable. */
const LINGER_MS = 1000

const ALWAYS: ShowWindow = { showFrom: -Infinity, hideAfter: Infinity }

/**
 * Each line's {@link ShowWindow}, by track and line index. The lines of all
 * these tracks together are grouped into verses split at pauses of at least
 * `leadMs` + {@link MIN_HIDDEN_MS}; a verse shows `leadMs` before it starts and
 * {@link LINGER_MS} after it ends. `leadMs` 0 shows every line all the time.
 * Blank lines are never drawn, so theirs don't matter. Compute once per song.
 */
export function lineWindows(timelines: readonly Timeline[], leadMs: number): ShowWindow[][] {
  const windows = timelines.map((t) => t.lines.map(() => ALWAYS))
  if (leadMs <= 0) return windows
  let verse: ShowWindow | null = null
  let verseEnd = -Infinity
  for (const { track, line } of sungLines(timelines).sort((a, b) => a.line.start - b.line.start)) {
    if (!verse || line.start - verseEnd >= leadMs + MIN_HIDDEN_MS) {
      verse = { showFrom: line.start - leadMs, hideAfter: 0 }
      verseEnd = -Infinity
    }
    verseEnd = Math.max(verseEnd, line.end)
    verse.hideAfter = verseEnd + LINGER_MS
    windows[track]![line.index] = verse
  }
  return windows
}

export const shownAt = (window: ShowWindow, timeMs: number): boolean =>
  timeMs >= window.showFrom && timeMs < window.hideAfter

/** Lead-in for deciding when a track takes screen space, when lyrics otherwise show all the time. */
const TRACK_LEAD_MS = 3000

/**
 * When a track has lines on screen: its verses' {@link ShowWindow}s, in time
 * order. With `leadMs` 0 (lyrics always shown) a short lead is used instead,
 * so a track only takes space around its own verses. A track without synced
 * lines has none: it is never sung. Compute once per track.
 */
export function trackWindows(timeline: Timeline, leadMs: number): ShowWindow[] {
  return [...new Set(lineWindows([timeline], leadMs > 0 ? leadMs : TRACK_LEAD_MS)[0])]
    .filter((w) => Number.isFinite(w.showFrom))
    .sort((a, b) => a.showFrom - b.showFrom)
}

/**
 * Indices of the tracks with lines on screen at `timeMs`. With `fillGaps`,
 * when no track is on, the tracks of the next verse to come are returned
 * instead, or after the last verse the tracks that sang it (for showing
 * lyrics all the time).
 */
export function activeTracks(windows: readonly ShowWindow[][], timeMs: number, fillGaps = false): number[] {
  const on = windows.flatMap((ws, i) => (ws.some((w) => shownAt(w, timeMs)) ? [i] : []))
  if (on.length || !fillGaps) return on
  const nextStart = (ws: readonly ShowWindow[]) => ws.find((w) => w.showFrom > timeMs)?.showFrom ?? Infinity
  const soonest = Math.min(...windows.map(nextStart))
  if (Number.isFinite(soonest)) return windows.flatMap((ws, i) => (nextStart(ws) === soonest ? [i] : []))
  const lastEnd = (ws: readonly ShowWindow[]) => Math.max(...ws.map((w) => w.hideAfter))
  const latest = Math.max(...windows.map(lastEnd))
  return Number.isFinite(latest) ? windows.flatMap((ws, i) => (lastEnd(ws) === latest ? [i] : [])) : []
}

/** Lines shown together by `Still` lyrics: indices `start` to `end` inclusive. */
export interface Page {
  start: number
  end: number
  /** Where the first line sits, in lines from the centre. */
  top: number
}

/** Where line `index` of `page` sits, in lines from the centre. */
export const placeOnPage = (page: Page, index: number): number => page.top + index - page.start

/** Whether line `index` of `page` would cover the last line of the page `before` it. */
const covers = (page: Page, index: number, before: Page): boolean =>
  Math.abs(placeOnPage(page, index) - placeOnPage(before, before.end)) < 1

/**
 * The pages of `Still` lyrics: the paragraphs (the lines between blank lines),
 * cut into pieces of at most `maxLines` so long verses still fit. Pages are
 * centred, but one whose first line would cover the last line before it goes
 * just below that line instead, so {@link linesOnPage} can show both. Compute
 * once per track.
 */
export function stillPages(timeline: Timeline, maxLines: number): Page[] {
  const pages: Page[] = []
  for (const { index, syllables } of timeline.lines) {
    if (!syllables.length) continue
    const page = pages.at(-1)
    if (page?.end === index - 1 && index - page.start < maxLines) page.end = index
    else pages.push({ start: index, end: index, top: 0 })
  }
  pages.forEach((page, i) => {
    page.top = (page.start - page.end) / 2
    const before = pages[i - 1]
    if (before && covers(page, page.start, before)) page.top = placeOnPage(before, before.end) + 1
  })
  return pages
}

/** Pages of one line each, that take turns in the same spot. */
export const spotPages = (timeline: Timeline): Page[] =>
  sungLines([timeline]).map(({ line: { index } }) => ({ start: index, end: index, top: 0 }))

/**
 * The lines `Still` lyrics show: the page with the line in focus. While its
 * last line is being sung, the next page already takes the place of the lines
 * that are done, so there is time to read it; lines without room wait.
 */
export function linesOnPage(pages: readonly Page[], focusIndex: number, focusSung: boolean): number[] {
  const i = pages.findIndex((p) => focusIndex <= p.end)
  const page = pages[i]
  if (!page) return []
  const lines = (p: Page) => Array.from({ length: p.end - p.start + 1 }, (_, n) => p.start + n)
  const next = pages[i + 1]
  if (!next || !focusSung || focusIndex !== page.end) return lines(page)
  return [page.end, ...lines(next).filter((index) => !covers(next, index, page))]
}
