import { describe, expect, it } from 'vitest'
import {
  buildTimeline,
  buildGaps,
  gapAt,
  focusLineIndex,
  lineWindows,
  MAX_TRAILING_SYLLABLE_MS,
  activeTracks,
  linesOnPage,
  scrollPath,
  scrollPosition,
  trackWindows,
  shownAt,
  splitSyllables,
  stillPages,
  sungFrom,
  syllableProgress,
} from '../src/kfn/timeline'

const lyrics = (texts: string[], syncs: number[]) => ({ texts, syncs })

describe('splitSyllables', () => {
  it('splits on slashes and spaces, keeping word spacing', () => {
    expect(splitSyllables('A/ka/i ho/p/pe')).toEqual(['A', 'ka', 'i ', 'ho', 'p', 'pe'])
    expect(splitSyllables('One Pie/ce')).toEqual(['One ', 'Pie', 'ce'])
    expect(splitSyllables('  double  space ')).toEqual(['double ', 'space'])
    expect(splitSyllables('')).toEqual([])
  })

  it('joins words linked by underscores into one syllable, shown with a space', () => {
    expect(splitSyllables('Cru/ci/fied, I_am the')).toEqual(['Cru', 'ci', 'fied, ', 'I am ', 'the'])
    expect(splitSyllables('sen/ton, and_sweep')).toEqual(['sen', 'ton, ', 'and sweep'])
    expect(buildTimeline(lyrics(['what_is right'], [100, 200])).warnings).toEqual([])
  })
})

describe('buildTimeline', () => {
  const t = buildTimeline(lyrics(['Ka/ra o/ke', '', 'O/kej'], [100, 150, 200, 250, 1000, 1040]))

  it('assigns centisecond syncs as millisecond starts in order', () => {
    expect(t.warnings).toEqual([])
    expect(t.lines[0]!.syllables.map((s) => [s.text, s.start, s.end])).toEqual([
      ['Ka', 1000, 1500],
      ['ra ', 1500, 2000],
      ['o', 2000, 2500],
      ['ke', 2500, 2500 + MAX_TRAILING_SYLLABLE_MS],
    ])
    expect(t.lines[0]).toMatchObject({ start: 1000, end: 4000 })
  })

  it('places blank lines after the previous line', () => {
    expect(t.lines[1]).toMatchObject({ syllables: [], start: 4000, end: 4000 })
  })

  it('keeps one of several blank lines in a row', () => {
    const { lines } = buildTimeline(lyrics(['', '', 'a', '', '', '', 'b', '', 'c'], [100, 200, 300]))
    expect(lines.map((l) => l.syllables[0]?.text ?? '')).toEqual(['', 'a', '', 'b', '', 'c'])
    expect(lines.map((l) => l.index)).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('never starts a line later than it ends, even with a sync mark far too late', () => {
    const late = buildTimeline(lyrics(['a', 'b', 'c'], [100, 90_000, 500]))
    expect(late.lines.map((l) => [l.start, l.end])).toEqual([
      [1000, 2500],
      [5000, 5000],
      [5000, 6500],
    ])
    expect(lineWindows(late, 3000).every((w) => shownAt(w, 5500))).toBe(true)
  })

  it('does not let a trailing syllable overlap the next line', () => {
    const tight = buildTimeline(lyrics(['a', 'b'], [100, 120]))
    expect(tight.lines[0]!.end).toBe(1200)
    expect(tight.lines[1]!.end).toBe(1200 + MAX_TRAILING_SYLLABLE_MS)
  })

  it('applies the global shift', () => {
    expect(buildTimeline(lyrics(['a'], [100]), -10).lines[0]!.start).toBe(900)
  })

  it('warns about sync count mismatches', () => {
    const missing = buildTimeline(lyrics(['a/b/c'], [100]))
    expect(missing.warnings[0]).toMatch(/3 syllables but only 1/)
    expect(buildTimeline(lyrics(['a'], [1, 2])).warnings[0]).toMatch(/1 syllables but 2/)
  })

  it('leaves out text without sync marks', () => {
    const cut = buildTimeline(lyrics(['a b', 'c/d e', 'f'], [100, 200, 300]))
    expect(cut.lines.map((l) => l.syllables.map((s) => s.text))).toEqual([['a ', 'b'], ['c'], []])
    expect(cut.lines[1]).toMatchObject({ start: 3000, end: 3000 + MAX_TRAILING_SYLLABLE_MS })
  })
})

describe('sungFrom', () => {
  const from = (syncs: number[]) => {
    const { lines } = buildTimeline({ texts: ['one two', 'three four'], syncs })
    return lines.map((line) => line.syllables.map((syl) => sungFrom(line, syl)))
  }

  it("is a syllable's start", () => {
    expect(from([100, 200, 300, 400])).toEqual([
      [1000, 2000],
      [3000, 4000],
    ])
  })

  it('stays within the line when a mark comes too late or too early', () => {
    expect(from([100, 6000, 300, 200])).toEqual([
      [1000, 3000],
      [3000, 3000],
    ])
  })
})

describe('syllableProgress / focusLineIndex', () => {
  const t = buildTimeline(lyrics(['a b', 'c'], [100, 200, 500]))

  it('interpolates syllable progress', () => {
    const syl = t.lines[0]!.syllables[0]!
    expect(syllableProgress(syl, 0)).toBe(0)
    expect(syllableProgress(syl, 1500)).toBe(0.5)
    expect(syllableProgress(syl, 5000)).toBe(1)
  })

  it('finds the line in focus', () => {
    expect(focusLineIndex(t, 0)).toBe(0)
    expect(focusLineIndex(t, 2500)).toBe(0)
    // After line 0 ends, focus moves on to the next line before it starts.
    expect(focusLineIndex(t, 4000)).toBe(1)
    expect(focusLineIndex(t, 60_000)).toBe(1)
  })
})

describe('buildGaps / gapAt', () => {
  const findGap = (timelines: Parameters<typeof buildGaps>[0], t: number) => gapAt(buildGaps(timelines), t)

  // Syllables: a 1.0–1.5 s, b 1.5–3.0 s (last of its line, capped at +1.5 s),
  // then c 12.0–13.5 s and d 14.0–15.5 s.
  const t = buildTimeline(lyrics(['a b', 'c', 'd'], [100, 150, 1200, 1400]))

  it('reports the intro before the first line', () => {
    expect(findGap([t], 0)).toEqual({ startMs: 0, endMs: 1000 })
    expect(findGap([t], 999)).toEqual({ startMs: 0, endMs: 1000 })
  })

  it('reports long pauses between lines as interludes', () => {
    expect(findGap([t], 1200)).toBeNull() // singing
    expect(findGap([t], 3000)).toEqual({ startMs: 3000, endMs: 12000 })
    expect(findGap([t], 11999)).toEqual({ startMs: 3000, endMs: 12000 })
    expect(findGap([t], 12000)).toBeNull()
  })

  it('ignores short pauses and the time after the last line', () => {
    expect(findGap([t], 13700)).toBeNull() // 0.5 s between c and d
    expect(findGap([t], 60_000)).toBeNull()
  })

  it('only counts a gap when no track is singing', () => {
    const other = buildTimeline(lyrics(['x'], [700])) // 7.0–8.5 s, inside the solo gap
    expect(findGap([t, other], 5000)).toBeNull() // 3.0–7.0 s is shorter than an interlude
    expect(findGap([t, other], 9000)).toBeNull() // 8.5–12.0 s is too
    expect(findGap([t, other], 500)).toEqual({ startMs: 0, endMs: 1000 })
  })

  it('returns the same object for as long as a gap lasts', () => {
    const gaps = buildGaps([t])
    expect(gapAt(gaps, 4000)).toBe(gapAt(gaps, 9000))
  })

  it('handles songs without lyrics', () => {
    expect(findGap([buildTimeline(lyrics([], []))], 0)).toBeNull()
    expect(findGap([], 0)).toBeNull()
  })
})

describe('lineWindows / shownAt', () => {
  // Lines: a b 1.0–3.0 s, then c 12.0–13.5 s and d 14.0–15.5 s.
  const t = buildTimeline(lyrics(['a b', 'c', 'd'], [100, 150, 1200, 1400]))

  it('shows a verse from the lead-in before it until a second after it', () => {
    expect(lineWindows(t, 3000)).toEqual([
      { showFrom: -2000, hideAfter: 4000 },
      { showFrom: 9000, hideAfter: 16500 },
      { showFrom: 9000, hideAfter: 16500 },
    ])
  })

  it('keeps lines together across pauses too short to be worth hiding', () => {
    const [first, second] = lineWindows(t, 8500)
    expect(second).toBe(first)
    expect(first).toEqual({ showFrom: -7500, hideAfter: 16500 })
  })

  it('hides lines outside their window', () => {
    const windows = lineWindows(t, 3000)
    expect(shownAt(windows[1]!, 8999)).toBe(false)
    expect(shownAt(windows[1]!, 9000)).toBe(true)
    expect(shownAt(windows[0]!, 3999)).toBe(true)
    expect(shownAt(windows[0]!, 4000)).toBe(false)
  })

  it('shows every line all the time without a lead-in', () => {
    for (const w of lineWindows(t, 0)) expect(shownAt(w, 1e9) && shownAt(w, -1e9)).toBe(true)
  })

  it('puts blank lines with the verse before them', () => {
    const b = buildTimeline(lyrics(['', 'a', '', 'b'], [100, 2000]))
    const [lead, a, blank, bLine] = lineWindows(b, 3000)
    expect(lead).toBe(a)
    expect(blank).toBe(a)
    expect(bLine).not.toBe(a)
  })

  it('hides a line that is only partly synced after its last synced syllable', () => {
    const [line] = lineWindows(buildTimeline(lyrics(['a b c'], [1000, 1100])), 3000)
    expect(shownAt(line!, 13_400)).toBe(true) // 11 s + the last syllable's 1.5 s + 1 s
    expect(shownAt(line!, 13_600)).toBe(false)
  })
})

describe('trackWindows / activeTracks', () => {
  // Track 0 sings at 1 s and 30 s; track 1 at 10 s; track 2 at 10.5 s (overlapping track 1).
  const a = buildTimeline(lyrics(['A', 'B'], [100, 3000]))
  const b = buildTimeline(lyrics(['C'], [1000]))
  const c = buildTimeline(lyrics(['D'], [1050]))
  const windows = [a, b, c].map((t) => trackWindows(t, 2000))

  it('gives each verse of a track one window, in time order', () => {
    expect(windows[0]!.map((w) => w.showFrom)).toEqual([-1000, 28_000])
    expect(windows[1]).toHaveLength(1)
  })

  it('lists the tracks with lines on screen', () => {
    expect(activeTracks(windows, 500)).toEqual([0])
    expect(activeTracks(windows, 9000)).toEqual([1, 2])
    expect(activeTracks(windows, 20_000)).toEqual([])
    expect(activeTracks(windows, 29_000)).toEqual([0])
  })

  it('fills gaps with the tracks of the next verse, when asked', () => {
    expect(activeTracks(windows, 20_000, true)).toEqual([0])
    expect(activeTracks(windows, 5000, true)).toEqual([1])
    expect(activeTracks(windows, 60_000, true)).toEqual([0]) // after the last verse: who sang it
  })

  it('never makes a track without synced lines active', () => {
    const unsynced = trackWindows(buildTimeline(lyrics(['E'], [])), 2000)
    expect(unsynced).toEqual([])
    expect(activeTracks([...windows, unsynced], 20_000)).toEqual([])
  })

  it('uses a short lead when lyrics show all the time', () => {
    expect(trackWindows(b, 0)[0]!.showFrom).toBe(7000)
  })
})

describe('scrollPath / scrollPosition', () => {
  const at = (texts: string[], syncs: number[]) => {
    const path = scrollPath(buildTimeline(lyrics(texts, syncs)))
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

describe('stillPages / linesOnPage', () => {
  /** Pages of the given texts, sung a second apart. */
  const pagesOf = (texts: string[], maxLines: number) =>
    stillPages(
      buildTimeline(
        lyrics(
          texts,
          texts.filter(Boolean).map((_, i) => (i + 1) * 100),
        ),
      ),
      maxLines,
    )
  // Paragraphs: lines 0-2, then 4-9 (6 lines).
  const pages = pagesOf(['a', 'b', 'c', '', 'd', 'e', 'f', 'g', 'h', 'i'], 4)

  it('makes a page of each paragraph, cut into at most maxLines', () => {
    expect(pages.map((p) => [p.start, p.end])).toEqual([
      [0, 2],
      [4, 7],
      [8, 9],
    ])
  })

  it('centres each page', () => {
    expect(pages.map((p) => p.top)).toEqual([-1, -1.5, -0.5])
  })

  it('shows one page until its last line is sung', () => {
    expect(linesOnPage(pages, 4, true)).toEqual([4, 5, 6, 7])
    expect(linesOnPage(pages, 7, false)).toEqual([4, 5, 6, 7])
  })

  it('brings in the next page around the last line while that is sung', () => {
    const back2back = pagesOf(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], 4)
    // Line 7 would cover line 3, so it waits until that is done.
    expect(linesOnPage(back2back, 3, true)).toEqual([3, 4, 5, 6])
    expect(linesOnPage(back2back, 4, false)).toEqual([4, 5, 6, 7])
  })

  it('has nothing to bring in after the last page', () => {
    expect(linesOnPage(pages, 9, true)).toEqual([8, 9])
    expect(linesOnPage([], 0, false)).toEqual([])
  })

  it('always has room for the first line of the next page', () => {
    for (const texts of [
      ['a', '', 'b', '', 'c'],
      ['a', '', 'b', 'c', '', 'd'],
      ['a', 'b', 'c', 'd', '', 'e', '', 'f', 'g'],
    ]) {
      const pages = pagesOf(texts, 4)
      for (const [i, page] of pages.slice(1).entries())
        expect(linesOnPage(pages, pages[i]!.end, true)).toContain(page.start)
    }
  })
})
