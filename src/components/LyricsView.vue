<script lang="ts">
import { ref } from 'vue'
import type { Timeline } from '../kfn/timeline'

/** One canvas for measuring lyrics, shared by every lyrics view. */
let canvas: CanvasRenderingContext2D | null | undefined

/** Line widths per timeline and font, so a band that comes and goes isn't measured again. */
let widthCache = new WeakMap<Timeline, Map<string, number[]>>()

/** Bumped when web fonts finish loading: widths measured before then used a fallback font. */
const fontLoads = ref(0)
let watchingFonts = false

/** Each line's width in em, in `font` (CSS, at 100px). Reactive to font loads when called from a computed. */
function lineWidthsInEm(timeline: Timeline, font: string): number[] {
  void fontLoads.value
  if (!watchingFonts) {
    watchingFonts = true
    document.fonts?.addEventListener('loadingdone', () => {
      widthCache = new WeakMap()
      fontLoads.value++
    })
  }
  const byFont = widthCache.get(timeline) ?? new Map<string, number[]>()
  widthCache.set(timeline, byFont)
  let widths = byFont.get(font)
  if (!widths) {
    canvas ??= document.createElement('canvas').getContext('2d')
    widths = timeline.lines.map((line) => {
      const text = line.syllables.map((s) => s.text).join('')
      if (!canvas) return text.length * 0.6
      canvas.font = font
      return canvas.measureText(text).width / 100
    })
    byFont.set(font, widths)
  }
  return widths
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useValue, type Clock } from '../composables/useValue'
import {
  fontWeight,
  lineMotion,
  LYRIC_STEP,
  lyricsTranslate,
  NO_SEL_TEXT_EFFECT,
  pushAt,
  willChangeFor,
} from '../kfn/effects'
import { ballAt, wipeFront } from '../kfn/wipe'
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
  syllableProgress,
  type TimedLine,
  type TimedSyllable,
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

/** Each line's width in em, in the font it is drawn in. */
const lineWidthsEm = computed(() => {
  const { fontStyle, fontWeight, fontFamily } = font.value
  return lineWidthsInEm(props.track.timeline, `${fontStyle} ${fontWeight} 100px ${fontFamily}`)
})

const focusIndex = computed(() => focusLineIndex(props.track.timeline, props.clock()))
const focusLine = computed(() => lines.value[focusIndex.value])

const shown = (line: TimedLine) => shownAt(props.layout.windows[line.index]!, props.clock())

const offsetX = useValue(() => props.track.effects.offsetX, props.clock)
const offsetY = useValue(() => props.track.effects.offsetY, props.clock)
const trajectory = useValue(() => props.track.effects.trajectory, props.clock)
/** How lines move; songs may switch it mid-song. */
const lineMove = computed(() => lineMotion(trajectory.value, props.motion))

/** The pages of `Still` lyrics. */
const pages = computed(() =>
  props.layout.spot ? spotPages(props.track.timeline) : stillPages(props.track.timeline, extent.value.page),
)
const focusSung = computed(() => !!focusLine.value && lineState(focusLine.value) !== 'future')

const isStill = computed(() => lineMove.value === 'still')
/** Whether lines glide all the time. */
const glides = computed(() => !isStill.value && props.scrolling === 'smooth')
/** Whether places are in seconds of scrolling, as in the shared column, and not in rows. */
const inSeconds = computed(() => !isStill.value && props.layout.unit === 'seconds')

/** The place in the middle; `Still` pages are centred themselves. */
const middle = computed(() => (isStill.value ? 0 : scrollPosition(props.layout.path, props.clock())))

/** How far from the middle a line can be and still be on screen. */
const reach = computed(() => {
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
const selEffect = useValue(() => e().selText, props.clock)

const willChange = computed(() => willChangeFor(props.clock(), e().offsetX, e().offsetY))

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
  const moved = offsetX.value * LYRIC_STEP.x
  const width = { left: free / 2 - moved, center: free - 2 * Math.abs(moved), right: free / 2 + moved }
  const allowed = Math.max(MIN_WIDTH, width[alignment])
  // As wide as the widest text before it is stretched, which would otherwise stick out on the wrong side.
  const box = allowed / Math.min(1, aspectRatio)
  const side = 50 - (alignment === 'center' ? box / 2 : box)
  return {
    '--anchor': `${ANCHOR}%`,
    '--left': alignment === 'left' ? '50%' : `${side}%`,
    '--right': alignment === 'right' ? '50%' : `${side}%`,
    '--width': allowed,
    transform: lyricsTranslate(offsetX.value, props.layout.raised ? offsetY.value : 0),
    // The lyrics can be anywhere on the screen, not only where this element is moved to.
    overflow: 'visible',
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
    '--sel-intensity': selEffect.value.intensity,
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

/**
 * CSS class animating the syllable being sung, per the song's selected-text
 * effect. Unknown names have no `.sel-*` rule and do nothing.
 */
function selClass(line: TimedLine, si: number): string | undefined {
  return line.index === focusIndex.value && si === selSyllable.value
    ? `sel sel-${selEffect.value.name}`
    : undefined
}

/** Whether the song pushes each syllable away for a moment as it is sung. That has no `.sel-*` rule: see {@link sylStyle}. */
const pushes = computed(() => selEffect.value.name === 'PushOneTime')

/** The focus line's syllable being sung, when the song has a `.sel-*` effect for it. */
const selSyllable = computed(() => {
  const line = focusLine.value
  if (selEffect.value === NO_SEL_TEXT_EFFECT || pushes.value || !line || lineState(line) !== 'current')
    return null
  const t = props.clock()
  const si = line.syllables.findIndex((syl) => {
    const p = syllableProgress(syl, t)
    return p > 0 && p < 1
  })
  return si < 0 ? null : si
})

const isSung = (line: TimedLine, syl: TimedSyllable) => props.clock() >= sungFrom(line, syl)
/** Where the song has pushed a syllable; undefined when it is in place. */
const pushOf = (line: TimedLine, syl: TimedSyllable) =>
  pushes.value ? pushAt(props.clock() - sungFrom(line, syl), selEffect.value.intensity) : undefined

/** CSS `transform` of the ball, which also follows the pushed syllable it is leaving. */
const ballTransform = computed(() => {
  const line = focusLine.value
  if (!props.ball || !line || !edges.value || !shown(line)) return undefined
  const ball = ballAt(line, edges.value, props.clock())
  if (!ball) return undefined
  const push = ball.follows && pushOf(line, ball.follows.syllable)
  const x = push ? push.x * ball.follows!.share : 0
  const y = push ? push.y * ball.follows!.share : 0
  return `translate(calc(${ball.x}px + ${x}em), ${y - ball.lift * 0.55}em) scaleX(${1 / style.value.aspectRatio})`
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
  const baseline = '(var(--line-height) / 2 + 0.35em)'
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
 * Pushed syllables have no wipe: see {@link sylStyle}. A string, as Vue writes
 * those only when they change, and objects in every frame.
 */
function layerStyle(layer: string) {
  if (pushes.value) return undefined
  return layer === 'fill' ? cuts.value.sung : cuts.value.unsung
}

/**
 * When the song pushes syllables, each one turns to its sung color as a whole:
 * it shows on the sung layer from its start, and on the unsung one until then.
 * In place, it is cut where it meets one on the other layer, as the wipe would.
 */
function sylStyle(layer: string, line: TimedLine, si: number) {
  if (!pushes.value) return undefined

  const syl = line.syllables[si]!
  const sung = isSung(line, syl)
  if (sung !== (layer === 'fill')) return { opacity: 0 }
  const push = pushOf(line, syl)
  if (push) return { transform: `translate(${push.x}em, ${push.y}em) scale(${push.scale})` }

  const neighbour = line.syllables[sung ? si + 1 : si - 1]
  if (!neighbour) return undefined
  const meets = isSung(line, neighbour) !== sung && !pushOf(line, neighbour)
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
    const started = line.syllables.filter((s) => props.clock() >= s.start).length
    if (started === 0) return BEFORE
    return started === line.syllables.length ? AFTER : `${edges.value[started]}px`
  }
  return front.value === null ? BEFORE : `${front.value}px`
}
</script>

<template>
  <div
    ref="root"
    class="lyrics"
    :class="[`motion-${lineMove}`, { glides, pushes, shadow: style.frameShadow, 'no-fade': !style.fade }]"
    :style="rootStyle"
  >
    <div
      v-if="windowLines.length"
      class="scroller"
      :style="{ transform: `translateY(calc(${-middle} * var(--step) * var(--dir)))` }"
    >
      <p
        v-for="line in windowLines"
        :key="line.index"
        class="line"
        :data-index="line.index"
        :class="[lineState(line), { hidden: !visible(line) }]"
        :style="{
          '--place': place(line),
          '--index': line.index,
          '--sung-until': sungUntil(line),
          '--fit': `calc(var(--width) * 1cqw / ${Math.max((lineWidthsEm[line.index] ?? 1) * style.aspectRatio, 0.01)})`,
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
            :style="layerStyle(layer)"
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
                :class="selClass(line, si)"
                :style="sylStyle(layer, line, si)"
                >{{ syl.text }}</span
              >
            </span>
          </span>
          <span
            v-if="line.index === focusIndex && ballTransform"
            class="ball"
            :style="{ transform: ballTransform }"
          />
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
}

/* Lines scroll up as they are sung; top-to-bottom lyrics mirror that, so upcoming lines sit above. */
.lyrics {
  --dir: 1;
  /* Room around each line's clipped layers for outlines and selected-text effects (a jump or zoom on the sung syllable). */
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

/* Still lyrics show a page at a time without moving: the page changes in place. */
.motion-still .scroller {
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
}

/* Each line goes over the one below, where its pushed syllables land. */
.pushes .line {
  z-index: calc(-1 * var(--index) * var(--dir));
}

.line.past {
  opacity: var(--past-opacity);
}

.line.hidden {
  opacity: 0;
}

/* Sits just above the glyphs; `transform` moves it every frame: see `ballTransform`. */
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

/* Selected-text effects on the syllable being sung (same on both layers so they stay aligned). */
.sel {
  --i: var(--sel-intensity, 1);
  transform-origin: 50% 80%;
}

.sel-LittleShake {
  animation: sel-shake 0.18s linear infinite alternate;
}

.sel-JumpOneTime {
  animation: sel-jump 0.35s ease-out;
}

.sel-ZoomIn {
  animation: sel-zoom 0.25s ease-out forwards;
}

.sel-ZoomOutAndIn {
  animation: sel-zoom-out-in 0.4s ease-in-out;
}

.sel-MoveLeft {
  animation: sel-move 0.3s ease-out forwards;
  --dx: -0.15em;
  --dy: 0em;
}

.sel-MoveRight {
  animation: sel-move 0.3s ease-out forwards;
  --dx: 0.15em;
  --dy: 0em;
}

.sel-MoveBottom {
  animation: sel-move 0.3s ease-out forwards;
  --dx: 0em;
  --dy: 0.15em;
}

.sel-MoveBottomLeft {
  animation: sel-move 0.3s ease-out forwards;
  --dx: -0.12em;
  --dy: 0.12em;
}

.sel-Shoot {
  animation: sel-shoot 0.35s ease-out;
}

@keyframes sel-shake {
  from {
    transform: translate(calc(-0.02em * var(--i)), 0) rotate(calc(-2deg * var(--i)));
  }
  to {
    transform: translate(calc(0.02em * var(--i)), calc(-0.01em * var(--i))) rotate(calc(2deg * var(--i)));
  }
}

@keyframes sel-jump {
  50% {
    transform: translateY(calc(-0.25em * var(--i)));
  }
}

@keyframes sel-zoom {
  to {
    transform: scale(calc(1 + 0.15 * var(--i)));
  }
}

@keyframes sel-zoom-out-in {
  30% {
    transform: scale(calc(1 - 0.12 * var(--i)));
  }
  70% {
    transform: scale(calc(1 + 0.12 * var(--i)));
  }
}

@keyframes sel-move {
  to {
    transform: translate(calc(var(--dx) * var(--i)), calc(var(--dy) * var(--i)));
  }
}

@keyframes sel-shoot {
  60% {
    transform: scale(calc(1 + 0.35 * var(--i)));
    opacity: 0.6;
  }
}

.syl {
  display: inline-block;
  white-space: pre;
}
</style>
