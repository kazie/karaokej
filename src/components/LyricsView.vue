<script lang="ts">
import { ref } from 'vue'
import type { Timeline } from '../kfn/timeline'

/** One canvas for measuring lyrics, shared by every lyrics view. */
let canvas: CanvasRenderingContext2D | null | undefined

/** Syllable edges per timeline and font, so a band that comes and goes isn't measured again. */
let edgeCache = new WeakMap<Timeline, Map<string, number[][]>>()

/** Bumped when web fonts finish loading: widths measured before then used a fallback font. */
const fontLoads = ref(0)
let watchingFonts = false

/**
 * Where the syllables of each line start in em, from 0, and then where the last
 * one ends, in `font` (CSS, at 100px). Reactive to font loads when called from a computed.
 */
function edgesInEm(timeline: Timeline, font: string): number[][] {
  void fontLoads.value
  if (!watchingFonts) {
    watchingFonts = true
    document.fonts?.addEventListener('loadingdone', () => {
      edgeCache = new WeakMap()
      fontLoads.value++
    })
  }
  const byFont = edgeCache.get(timeline) ?? new Map<string, number[][]>()
  edgeCache.set(timeline, byFont)
  let edges = byFont.get(font)
  if (!edges) {
    canvas ??= document.createElement('canvas').getContext('2d')
    if (canvas) canvas.font = font
    const width = (text: string) => (canvas ? canvas.measureText(text).width / 100 : text.length * 0.6)
    edges = timeline.lines.map((line) => {
      let end = 0
      return [0, ...line.syllables.map((syl) => (end += width(syl.text)))]
    })
    byFont.set(font, edges)
  }
  return edges
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useValue, type Clock } from '../composables/useValue'
import { canvasX, canvasY, fontWeight, lineMotion, LYRIC_STEP, valueAt, willChangeFor } from '../kfn/effects'
import { flies, FLIGHT_S, lineFlight, syllableFlight, type SyllableFlight } from '../kfn/flight'
import { ballAt, centerOf, wipeFront } from '../kfn/wipe'
import type { LyricsTrack } from '../kfn/song'
import { cssRgb, parseColor, type KfnRgba } from '../kfn/parseSongIni'
import {
  focusLineIndex,
  linesOnPage,
  placeOnPage,
  shownAt,
  spotPages,
  stillPages,
  sungFrom,
  type TimedLine,
  type TimedSyllable,
  syllableIndexAt,
} from '../kfn/timeline'
import { REACH, SCROLL_SPEED, scrollPosition, type TrackLayout } from '../kfn/placement'
import type {
  HighlightMode,
  MotionMode,
  OutlineWidth,
  ScrollingMode,
  SungLinesMode,
  TextWeight,
} from '../shared/protocol'

/**
 * Lyrics of one track, moving in the column that {@link LyricsStage} lays out. Sizes use container query units, so the
 * nearest `container-type: size` ancestor (the player stage) defines the scale.
 */
const props = withDefaults(
  defineProps<{
    track: LyricsTrack
    /** Current playback position (ms). */
    clock: Clock
    /**
     * Font height in % of the stage height per KaraFun font point. On narrow
     * (portrait) stages the width limits the size instead.
     */
    fontScale: number
    /** Where its lines are and when they show, from {@link LyricsStage}. */
    layout: TrackLayout
    /** This track has a part of the screen to itself; otherwise it shares the screen, and is where the song places it. */
    apart?: boolean
    /** Fewer lines around the one in focus. */
    compact?: boolean
    /** Bounce a ball over the syllables of the line being sung. */
    ball?: boolean
    /** Fill the sung color in with a smooth wipe, or a whole syllable at a time. */
    highlight?: HighlightMode
    /** Outline thickness, relative to the song's own `FrameType`. */
    outline?: OutlineWidth
    /** Whether the song decides if the text is bold, or it always is. */
    textWeight?: TextWeight
    /** Glide all the time, or move a whole line at a time. */
    scrolling?: ScrollingMode
    /** Whether the song decides which way lyrics move, or they always scroll up. */
    motion?: MotionMode
    /** Dim lines once they are sung, or let them keep their color. */
    sungLines?: SungLinesMode
  }>(),
  {
    apart: false,
    compact: false,
    ball: false,
    highlight: 'wipe',
    outline: 'normal',
    textWeight: 'song',
    scrolling: 'smooth',
    motion: 'song',
    sungLines: 'dim',
  },
)

/** Lines shown before and after the one in focus when they move line by line, and lines per `Still` page. */
const EXTENT = {
  normal: { before: 2, after: 3, page: 4 },
  compact: { before: 1, after: 1, page: 2 },
}
/** The middle of the lyrics, in % from the top: a little above that of the screen, as in KaraFun. */
const ANCHOR = 47
/** Room (% of the width) kept free at the sides of the screen. Lines that would need it are shrunk. */
const SIDE = 4
/** The least width (%) a line gets, also when the song moves it towards the side. */
const MIN_WIDTH = 20

const extent = computed(() => (props.compact ? EXTENT.compact : EXTENT.normal))
const lines = computed(() => props.track.timeline.lines)
const style = computed(() => props.track.style)

const font = computed(() => ({
  fontFamily: `'${style.value.fontFamily}', Arial, sans-serif`,
  fontWeight: fontWeight(style.value, props.textWeight),
  fontStyle: style.value.italic ? 'italic' : 'normal',
}))

/** Each line's syllable edges in em, in the font it is drawn in. */
const edgesEm = computed(() => {
  const { fontStyle, fontWeight, fontFamily } = font.value
  return edgesInEm(props.track.timeline, `${fontStyle} ${fontWeight} 100px ${fontFamily}`)
})

const focusIndex = computed(() => focusLineIndex(props.track.timeline, props.clock()))
const focusLine = computed(() => lines.value[focusIndex.value])

const shown = (line: TimedLine) => shownAt(props.layout.windows[line.index]!, props.clock())

const offsetX = useValue(() => props.track.effects.offsetX, props.clock)
const offsetY = useValue(() => props.track.effects.offsetY, props.clock)
const trajectory = useValue(() => props.track.effects.trajectory, props.clock)
const lineFlies = computed(() => props.layout.flight)
/** How lines move, unless they fly; songs may switch it mid-song. */
const lineMove = computed(() => lineMotion(trajectory.value, props.motion))

/** The pages of `Still` lyrics. */
const pages = computed(() =>
  props.layout.spot ? spotPages(props.track.timeline) : stillPages(props.track.timeline, extent.value.page),
)
const focusSung = computed(() => !!focusLine.value && lineState(focusLine.value) !== 'future')

const isStill = computed(() => lineMove.value === 'still')
/** Whether lines glide all the time. */
const glides = computed(() => !isStill.value && !lineFlies.value && props.scrolling === 'smooth')
/** Whether places are in seconds of scrolling, as in the shared column, and not in rows. */
const inSeconds = computed(() => !isStill.value && props.layout.unit === 'seconds')

/** The place in the middle; `Still` pages are centred themselves. */
const middle = computed(() => (isStill.value ? 0 : scrollPosition(props.layout.path, props.clock())))

/** How far from the middle a line can be and still be on screen. */
const reach = computed(() => {
  if (lineFlies.value) return { before: FLIGHT_S.after, after: FLIGHT_S.before }
  if (inSeconds.value) return { before: REACH, after: REACH }
  // Gliding rows are up to half a line off.
  const extra = glides.value ? 0.5 : 0
  return { before: extent.value.before + extra, after: extent.value.after + extra }
})

/** Whether `line` is within reach of the middle, or at most `extra` further away. */
function near(line: TimedLine, extra = 0): boolean {
  const away = props.layout.places[line.index]! - middle.value
  return away >= -reach.value.before - extra && away <= reach.value.after + extra
}

/** The `Still` lines on screen. */
const pageLines = computed(() => linesOnPage(pages.value, focusIndex.value, focusSung.value))

/** Where `line` sits: scrolling lines in their column, `Still` ones on their page. */
function place(line: TimedLine): number {
  if (!isStill.value) return props.layout.places[line.index]!
  const page = pages.value.find((p) => line.index <= p.end)
  return page ? placeOnPage(page, line.index) : 0
}

/** The lines to render: those on screen, plus invisible ones next to them that can fade in or out. */
function linesToDraw(): TimedLine[] {
  if (!isStill.value)
    return lines.value.filter((l) => l.syllables.length && (near(l, 1) || lineState(l) === 'current'))
  const first = pageLines.value[0]
  const last = pageLines.value.at(-1)
  if (first === undefined || last === undefined) return []
  const { page } = extent.value
  return lines.value.slice(Math.max(0, first - page), last + page + 1)
}

/** The same array while the lines are the same: a singer with none on screen isn't drawn in every frame. */
const windowLines = computed<TimedLine[]>((previous) => {
  const next = linesToDraw()
  return previous?.length === next.length && next.every((l, i) => l === previous[i]) ? previous : next
})

/** Outline thickness per KaraFun `FrameN` level. */
const OUTLINE_EM_PER_LEVEL = 0.025
const OUTLINE_SCALE: Record<OutlineWidth, number> = { thin: 0.6, normal: 1, thick: 1.5, extra: 2.2 }

/**
 * Colors of one layer (sung or unsung text). The layer is drawn with opaque
 * text and faded as a whole to the text's transparency, so translucent text
 * shows the background, never the outline under it (half the outline lies
 * inside the glyphs). An outline more transparent than the text keeps the
 * difference; one more opaque fades with the text. Invisible text leaves just
 * the outline.
 */
function layerPaint(text = 'rgb(255 255 255)', frame = 'rgb(0 0 0)') {
  // Song colors parse back to channels; any other CSS color (e.g. from a story) is opaque.
  const t = parseColor(text)
  const f = parseColor(frame)
  const textAlpha = t?.alpha ?? 1
  const opacity = textAlpha > 0 ? textAlpha : (f?.alpha ?? 1)
  const rel = (css: string, c: KfnRgba | null) =>
    c && opacity > 0 ? cssRgb(c, Math.min(1, c.alpha / opacity)) : css
  return { text: rel(text, t), frame: rel(frame, f), opacity }
}

// The root style below only changes every frame while one of these does (see useValue).
const e = () => props.track.effects
const activeColor = useValue(() => e().activeColor, props.clock)
const inactiveColor = useValue(() => e().inactiveColor, props.clock)
const frameColor = useValue(() => e().frameColor, props.clock)
const inactiveFrameColor = useValue(() => e().inactiveFrameColor, props.clock)

const willChange = computed(() => willChangeFor(props.clock(), e().offsetX, e().offsetY))

/** How far the song moves lyrics that share the screen, in % of its size. Positive is right and down. */
const offset = computed(() => ({
  x: offsetX.value * LYRIC_STEP.x,
  y: props.layout.raised ? -offsetY.value * LYRIC_STEP.y : 0,
}))

/** A font size in KaraFun points, for this stage. */
const cssSize = (points: number) =>
  `min(${points * props.fontScale}cqh, ${points * props.fontScale * 1.1}cqw)`

/** Height of a line of this font size. */
const lineHeight = (points: number) => `calc(1.5 * ${cssSize(points)})`

/**
 * Where the lyrics are. Sharing the screen, they are where the song places
 * them, and aligned to the middle: two singers can then have a side each. In a
 * band of their own they are aligned to the sides, and not moved out of it.
 */
const position = computed(() => {
  const { alignment, aspectRatio } = style.value
  const free = 100 - 2 * SIDE
  if (props.apart)
    return {
      '--anchor': '50%',
      '--left': `${SIDE}%`,
      '--right': `${SIDE}%`,
      '--width': free,
    }
  const moved = offset.value.x
  const width = { left: free / 2 - moved, center: free - 2 * Math.abs(moved), right: free / 2 + moved }
  const allowed = Math.max(MIN_WIDTH, width[alignment])
  // As wide as the widest text before it is stretched, which would otherwise stick out on the wrong side.
  const box = allowed / Math.min(1, aspectRatio)
  const side = 50 - (alignment === 'center' ? box / 2 : box)
  const shared = {
    '--left': alignment === 'left' ? '50%' : `${side}%`,
    '--right': alignment === 'right' ? '50%' : `${side}%`,
    '--width': allowed,
    // The lyrics can be anywhere on the screen, not only where this element is moved to.
    overflow: 'visible',
  }
  // Lines that fly do so around the middle of the screen: see `lineSpot`.
  if (lineFlies.value) return { ...shared, '--anchor': '50%' }
  return {
    ...shared,
    '--anchor': `${ANCHOR}%`,
    transform: `translate(${offset.value.x}cqw, ${offset.value.y}cqh)`,
    willChange: willChange.value,
  }
})

const rootStyle = computed(() => {
  const sung = layerPaint(activeColor.value, frameColor.value)
  const unsung = layerPaint(inactiveColor.value, inactiveFrameColor.value)
  return {
    ...font.value,
    '--align': style.value.alignment,
    '--font-size': cssSize(style.value.fontSize),
    '--line-height': lineHeight(style.value.fontSize),
    '--step': inSeconds.value ? `${SCROLL_SPEED}cqh` : lineHeight(props.layout.rowSize),
    '--active': activeColor.value,
    '--frame': frameColor.value,
    '--sung-text': sung.text,
    '--sung-frame': sung.frame,
    '--sung-opacity': sung.opacity,
    '--unsung-text': unsung.text,
    '--unsung-frame': unsung.frame,
    '--unsung-opacity': unsung.opacity,
    '--outline': `${style.value.frameWidth * OUTLINE_EM_PER_LEVEL * OUTLINE_SCALE[props.outline]}em`,
    '--past-opacity': props.sungLines === 'dim' ? 0.35 : 1,
    '--aspect': style.value.aspectRatio,
    ...position.value,
  }
})

// --- wipe and bouncing ball ----------------------------------------------------

const root = ref<HTMLElement>()
/** Measured syllable edges (px, relative to the line) of one line: left edges plus the last right edge. */
const measured = shallowRef<{ line: TimedLine; edges: number[] } | null>(null)
/** Measured edges of the line in focus (null until measured, e.g. before first render). */
const edges = computed(() =>
  measured.value && measured.value.line === focusLine.value ? measured.value.edges : null,
)

let resizeObserver: ResizeObserver | undefined
let observedLayer: Element | null = null

/** Measure the focus line's syllables; re-measured on line changes, resizes and font loads. */
function measure(): void {
  const line = focusLine.value
  const layer = line
    ? (root.value?.querySelector(`.line[data-index="${line.index}"] .base .text`) ?? null)
    : null
  const els = layer ? [...layer.querySelectorAll<HTMLElement>('.syl')] : []
  const last = els[els.length - 1]
  measured.value =
    line && last
      ? { line, edges: [...els.map((el) => el.offsetLeft), last.offsetLeft + last.offsetWidth] }
      : null
  if (layer !== observedLayer) {
    if (observedLayer) resizeObserver?.unobserve(observedLayer)
    if (layer) resizeObserver?.observe(layer)
    observedLayer = layer
  }
}

// A late-loading font changes glyph widths without resizing the line's box.
const remeasure = () => measure()
onMounted(() => {
  resizeObserver = new ResizeObserver(remeasure)
  measure()
  document.fonts?.addEventListener('loadingdone', remeasure)
})
onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  document.fonts?.removeEventListener('loadingdone', remeasure)
})
/** A line can come into focus long before it is drawn, and is measured once it is. */
const focusDrawn = computed(() => !!focusLine.value && windowLines.value.includes(focusLine.value))
// Right after the DOM update, before the browser paints the new line.
watch([focusLine, focusDrawn, () => props.fontScale, () => position.value['--width'], font], measure, {
  flush: 'post',
})

/**
 * Front edge of the color wipe on the line being sung. It travels from
 * syllable centre to centre, so a syllable is half filled as it starts (and as
 * the bouncing ball lands on it).
 */
const front = computed(() =>
  focusLine.value && edges.value ? wipeFront(focusLine.value, edges.value, props.clock()) : null,
)

// --- lines and syllables that fly ----------------------------------------------

/** Where a line is that flies, from the middle of the screen in % of its size. */
function lineSpot(line: TimedLine) {
  const spot = lineFlies.value && lineFlight(lineFlies.value, middle.value - props.layout.places[line.index]!)
  return spot && { ...spot, x: spot.x + offset.value.x, y: spot.y + offset.value.y }
}

function lineTransform(line: TimedLine): string | undefined {
  const spot = lineSpot(line)
  return spot && `translate(${spot.x * spot.scale}cqw, ${spot.y * spot.scale}cqh) scale(${spot.scale})`
}

/** The effect on each syllable, by line: the one the song has as it starts. Null for lines where none flies. */
const syllableEffects = computed(() =>
  lines.value.map((line) => {
    const effects = line.syllables.map((syl) => valueAt(e().selText, sungFrom(line, syl)))
    return effects.some(flies) ? effects : null
  }),
)
/** Whether the song makes any of this singer's syllables fly as they are sung. */
const syllablesFly = computed(() => syllableEffects.value.some((effects) => effects))

const isSung = (line: TimedLine, syl: TimedSyllable) => props.clock() >= sungFrom(line, syl)
/** Where the song has taken a syllable; undefined when it is in place. */
function flightAt(line: TimedLine, si: number): SyllableFlight | undefined {
  const effect = syllableEffects.value[line.index]?.[si]
  return effect && syllableFlight(effect, props.clock() - sungFrom(line, line.syllables[si]!))
}

/** The CSS class for a line's state. It isn't past until its last syllable is out of sight or back in its place. */
function stateClass(line: TimedLine) {
  const state = lineState(line)
  return state === 'past' && flightAt(line, line.syllables.length - 1)?.opacity ? 'current' : state
}

/** The point of a line that is where the song places it, for edges in order: its left end, middle or right end. */
function fixedPoint(edges: readonly number[]): number {
  const [first, last] = [edges[0]!, edges.at(-1)!]
  return { left: first, center: (first + last) / 2, right: last }[style.value.alignment]
}

/** That point of `line`, from the middle of the screen, as CSS lengths, for a flight of syllable `si`. */
function fixedSpot(line: TimedLine, si: number) {
  const spot = lineSpot(line)
  if (spot) return { x: `${spot.x}cqw`, y: `${spot.y}cqh` }
  // Line by line, the lyrics only step on now and then, and the flight goes on from where it started.
  const steps = !isStill.value && !glides.value
  const inMiddle = steps
    ? scrollPosition(props.layout.path, sungFrom(line, line.syllables[si]!))
    : middle.value
  const scrolled = `${place(line) - inMiddle} * var(--step) * var(--dir)`
  if (props.apart) {
    const side = { left: -1, center: 0, right: 1 }[style.value.alignment]
    return { x: `${side * (50 - SIDE)}cqw`, y: scrolled }
  }
  return { x: `${offset.value.x}cqw`, y: `${ANCHOR - 50 + offset.value.y}cqh + ${scrolled}` }
}

/** The way syllable `si`'s flight takes something at `x` (CSS length from the line's fixed point), or `share` of that way. */
function carried(line: TimedLine, si: number, flight: SyllableFlight, x: string, share = 1) {
  const from = fixedSpot(line, si)
  const away = (flight.scale - 1) * share
  // What is inside a stretched line is stretched along.
  const { aspectRatio } = style.value
  return {
    x: `(${from.x} / ${aspectRatio} + ${x}) * ${away} + ${canvasX(flight.x * share)} / ${aspectRatio}`,
    y: `(${from.y}) * ${away} + ${canvasY(flight.y * share)}`,
  }
}

/** How far below the middle of a line its letters stand: they tip over and lean around that. */
const FOOT_EM = 0.35

/** A string, as Vue writes those only when they change. */
const HIDDEN = 'opacity: 0'

/** The styles for a syllable that flies. */
function flightStyle(line: TimedLine, si: number, flight: SyllableFlight) {
  if (!flight.opacity) return HIDDEN
  const edges = edgesEm.value[line.index]!
  const { x, y } = carried(line, si, flight, `${centerOf(edges, si) - fixedPoint(edges)}em`)
  const { scale, tilt, opacity } = flight
  return {
    transform: `translate(calc(${x}), calc(${y} + ${FOOT_EM * scale * (1 - tilt)}em)) scale(${scale}, ${scale * tilt})`,
    opacity,
  }
}

/** The style of the ball, which also follows the flying syllable it is leaving. */
const ballStyle = computed(() => {
  const line = focusLine.value
  if (!props.ball || !line || !edges.value || !shown(line)) return undefined
  const ball = ballAt(line, edges.value, props.clock())
  if (!ball) return undefined
  const flight = ball.follows && flightAt(line, ball.follows.index)
  // It left with the syllable, and lands on the next one.
  if (flight && !flight.opacity) return undefined
  const transform = `translate(${ball.x}px, ${-ball.lift * 0.55}em) scaleX(${1 / style.value.aspectRatio})`
  if (!flight) return { transform }
  const { index, share } = ball.follows!
  const { x, y } = carried(line, index, flight, `${ball.x - fixedPoint(edges.value)}px`, share)
  return {
    transform: `translate(calc(${x}), calc(${y})) ${transform}`,
    // Without a next syllable to land on, it leaves with the last one, and fades out on its way.
    opacity: flight.leaves && index === line.syllables.length - 1 ? share : 1,
  }
})

/** Just past either end of a line or syllable, with room for outlines (`--bleed`). */
const BEFORE = 'calc(-1 * var(--bleed))'
const AFTER = 'calc(100% + var(--bleed))'

/** How far italic letters lean, per em of height: 12 degrees. */
const LEAN = 0.21

/**
 * CSS `clip-path` for the part of a line or syllable to the left or right of
 * `x`. In italics the cut leans with the letters, around their baseline.
 */
function cutAt(x: string, italic: boolean) {
  if (!italic)
    return {
      left: `inset(${BEFORE} calc(100% - ${x}) ${BEFORE} ${BEFORE})`,
      right: `inset(${BEFORE} ${BEFORE} ${BEFORE} ${x})`,
    }
  const baseline = `(var(--line-height) / 2 + ${FOOT_EM}em)`
  const top = `calc(${x} + ${LEAN} * (var(--bleed) + ${baseline})) ${BEFORE}`
  const bottom = `calc(${x} - ${LEAN} * (var(--line-height) + var(--bleed) - ${baseline})) ${AFTER}`
  return {
    left: `polygon(${BEFORE} ${BEFORE}, ${top}, ${bottom}, ${BEFORE} ${AFTER})`,
    right: `polygon(${top}, ${AFTER} ${BEFORE}, ${AFTER} ${AFTER}, ${bottom})`,
  }
}

/** The styles that cut text. A syllable's shadow is a shifted copy, so its cuts shift back by `--shift`. */
const cuts = computed(() => {
  const { italic } = style.value
  const wipe = cutAt('var(--sung-until)', italic)
  return {
    sung: `clip-path: ${wipe.left}`,
    unsung: `clip-path: ${wipe.right}`,
    syllableStart: `clip-path: ${cutAt('calc(0% - var(--shift, 0em))', italic).right}`,
    syllableEnd: `clip-path: ${cutAt('calc(100% - var(--shift, 0em))', italic).left}`,
  }
})

/**
 * The unsung layer shows right of the wipe, and the sung layer left of it.
 * Lines with flying syllables have no wipe: see {@link sylStyle}. A string, as
 * Vue writes those only when they change, and objects in every frame.
 */
function layerStyle(layer: string, line: TimedLine) {
  if (syllableEffects.value[line.index]) return undefined
  return layer === 'fill' ? cuts.value.sung : cuts.value.unsung
}

/**
 * When syllables fly, each one turns to its sung color as a whole: it shows on
 * the sung layer from its start, and on the unsung one until then. In place, it
 * is cut where it meets one on the other layer, as the wipe would.
 */
function sylStyle(layer: string, line: TimedLine, si: number) {
  if (!syllableEffects.value[line.index]) return undefined

  const sung = isSung(line, line.syllables[si]!)
  if (sung !== (layer === 'fill')) return HIDDEN
  const flight = flightAt(line, si)
  if (flight) return flightStyle(line, si, flight)

  const next = sung ? si + 1 : si - 1
  const neighbour = line.syllables[next]
  if (!neighbour) return undefined
  const meets = isSung(line, neighbour) !== sung && !flightAt(line, next)
  if (!meets) return undefined
  return sung ? cuts.value.syllableEnd : cuts.value.syllableStart
}

function visible(line: TimedLine): boolean {
  if (!shown(line)) return false
  if (!isStill.value) return near(line) || lineState(line) === 'current'
  // In a spot, lines only show in turn.
  return props.layout.spot || pageLines.value.includes(line.index)
}

function lineState(line: TimedLine): 'past' | 'current' | 'future' {
  const t = props.clock()
  if (line.end <= t) return 'past'
  if (line.start <= t) return 'current'
  return 'future'
}

/** The outline copy under the text, unless the song has no outline (or shadow) at all. */
const copies = computed(() =>
  style.value.frameWidth > 0 || style.value.frameShadow ? ['stroke', 'text'] : ['text'],
)

/**
 * Where the sung part of `line` ends, as a CSS length from the line's left
 * edge: the sung layer shows left of it and the unsung layer right of it, so
 * translucent text never has the other layer under it.
 */
function sungUntil(line: TimedLine): string {
  const state = lineState(line)
  if (state !== 'current') return state === 'past' ? AFTER : BEFORE
  if (line.index !== focusIndex.value || !edges.value) return BEFORE
  if (props.highlight === 'instant') {
    const next = syllableIndexAt(line, props.clock()) + 1
    return next === line.syllables.length ? AFTER : `${edges.value[next]}px`
  }
  return front.value === null ? BEFORE : `${front.value}px`
}
</script>

<template>
  <div
    ref="root"
    class="lyrics"
    :class="[
      `motion-${lineMove}`,
      {
        glides,
        flying: lineFlies,
        'syllables-fly': syllablesFly,
        shadow: style.frameShadow,
        'no-fade': !style.fade,
      },
    ]"
    :style="rootStyle"
  >
    <div
      v-if="windowLines.length"
      class="scroller"
      :style="{
        transform: lineFlies ? undefined : `translateY(calc(${-middle} * var(--step) * var(--dir)))`,
      }"
    >
      <p
        v-for="line in windowLines"
        :key="line.index"
        class="line"
        :data-index="line.index"
        :class="[stateClass(line), { hidden: !visible(line) }]"
        :style="{
          transform: lineTransform(line),
          '--place': lineFlies ? 0 : place(line),
          '--index': line.index,
          // Lines with flying syllables have no wipe.
          '--sung-until': syllableEffects[line.index] ? undefined : sungUntil(line),
          '--fit': `calc(var(--width) * 1cqw / ${Math.max((edgesEm[line.index]?.at(-1) ?? 1) * style.aspectRatio, 0.01)})`,
        }"
      >
        <!-- Stretched as the song asks; measurements, the wipe and the ball are all inside, so they stretch along. -->
        <span class="stretch">
          <!-- Each layer: an outline copy of the text under the text itself, clipped at the wipe. -->
          <span
            v-for="layer in ['base', 'fill']"
            :key="layer"
            class="layer"
            :class="layer"
            :style="layerStyle(layer, line)"
            :aria-hidden="layer === 'fill' || undefined"
          >
            <span
              v-for="copy in copies"
              :key="copy"
              class="copy"
              :class="copy"
              :aria-hidden="copy === 'stroke' || undefined"
            >
              <span
                v-for="(syl, si) in line.syllables"
                :key="si"
                class="syl"
                :style="sylStyle(layer, line, si)"
                >{{ syl.text }}</span
              >
            </span>
          </span>
          <span v-if="line.index === focusIndex && ballStyle" class="ball" :style="ballStyle" />
        </span>
      </p>
    </div>
  </div>
</template>

<style scoped>
.lyrics {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.scroller {
  position: absolute;
  inset-inline: var(--left) var(--right);
  top: calc(var(--anchor) - var(--line-height) / 2);
  font-size: var(--font-size);
  line-height: var(--line-height);
  text-align: var(--align);
  transition: transform 0.4s ease-out;
  /* Lines can go below each other (`z-index`), but never below the background. */
  isolation: isolate;
}

/* Lines scroll up as they are sung; top-to-bottom lyrics mirror that, so upcoming lines sit above. */
.lyrics {
  --dir: 1;
  /* Room around each line's clipped layers for outlines. */
  --bleed: 1.5em;
}

.motion-down {
  --dir: -1;
}

/* The position itself moves every frame. On a layer of its own, text can sit between two pixels, so it glides evenly. */
.glides .scroller {
  transition: none;
  will-change: transform;
}

/* Still lyrics show a page at a time without moving: the page changes in place. Lines that fly move by themselves. */
.motion-still .scroller,
.flying .scroller {
  transition: none;
}

/* `IsFade=0`: lines appear and disappear at once. */
.no-fade .line {
  transition: none;
}

/* Lines sit at fixed slots, so rendering only a window of them keeps the layout stable. */
.line {
  position: absolute;
  inset-inline: 0;
  top: calc(var(--place) * var(--step) * var(--dir));
  margin: 0;
  height: var(--line-height);
  /* Shrink lines that would be wider than the stage allows. */
  font-size: min(var(--font-size), var(--fit));
  white-space: nowrap;
  transition: opacity 0.4s;
  /* Lines that fly grow and shrink around the point that the song places. */
  transform-origin: var(--align) center;
}

/* Each line goes over the one below, where its flying syllables can land. */
.syllables-fly .line {
  z-index: calc(-1 * var(--index) * var(--dir));
}

.line.past {
  opacity: var(--past-opacity);
}

.line.hidden {
  opacity: 0;
}

/* Sits just above the glyphs; `transform` moves it every frame: see `ballStyle`. */
.ball {
  position: absolute;
  top: 0.05em;
  left: -0.14em;
  width: 0.28em;
  height: 0.28em;
  border-radius: 50%;
  background: var(--active);
  box-shadow:
    0 0 0 0.04em var(--frame, #000),
    0 0.05em 0.12em rgb(0 0 0 / 0.5);
  pointer-events: none;
}

/* Wider (or narrower) glyphs, from the side the line is aligned to. */
.stretch {
  display: block;
  position: relative;
  transform: scaleX(var(--aspect, 1));
  transform-origin: var(--align) center;
}

/* Both layers hold the same text, so their glyphs line up exactly. */
.layer {
  display: block;
}

.fill {
  position: absolute;
  inset: 0;
}

/*
 * The sung and unsung layers meet at the wipe: see `layerStyle`.
 * Each is faded as a whole, so translucent colors show the background.
 */
.base {
  position: relative;
  --text: var(--unsung-text);
  --stroke: var(--unsung-frame);
  opacity: var(--unsung-opacity);
}

.fill {
  --text: var(--sung-text);
  --stroke: var(--sung-frame);
  opacity: var(--sung-opacity);
}

.copy {
  display: block;
  position: relative;
}

/* The outline is a stroked copy under the whole line, so one syllable's outline never paints over its neighbour. */
.stroke {
  position: absolute;
  inset: 0;
  /* Only the outline: filled glyphs would show through translucent text. */
  color: transparent;
  -webkit-text-stroke: calc(2 * var(--outline)) var(--stroke);
}

/* `FrameType=Shadow`: the copy sits down and right of the text instead of around it. */
.shadow .stroke {
  color: var(--stroke);
  -webkit-text-stroke: 0;
  --shift: calc(1.5 * var(--outline));
  transform: translate(var(--shift), var(--shift));
}

.text {
  color: var(--text);
}

.syl {
  display: inline-block;
  white-space: pre;
}
</style>
