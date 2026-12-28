import { curveFor, type Curve } from './curves'
import {
  cssRgb,
  float,
  kfnColor,
  nameAndFactor,
  parseColor,
  type AnimAction,
  type Animation,
  type LyricsStyle,
  type Trajectory,
} from './parseSongIni'
import type { MotionMode, TextWeight } from '../shared/protocol'

/** A value that holds from `startMs` until the next keyframe, after changing to it for `transitionMs`. */
export interface Keyframe<T> {
  startMs: number
  value: T
  transitionMs: number
  /** How the change goes from the last value to this one. */
  curve: Curve
  /** The value `done` (0 to 1, or past it for a moment) of the way between two others. Without it, values change at once. */
  mix?(from: T, to: T, done: number): T
}

export const clamp = (n: number) => Math.min(1, Math.max(0, n))

/** Width and height of the KaraFun canvas that offsets are expressed in. */
const KARAFUN_CANVAS = { width: 800, height: 600 } as const

/** A track that never changes. */
export const still = <T>(value: T): Keyframe<T>[] => [
  { startMs: 0, value, transitionMs: 0, curve: curveFor('Linear') },
]

/** CSS `transform` for a KaraFun canvas offset, relative to the nearest size container. */
export function canvasTranslate(x = 0, y = 0): string {
  return `translate(${(x / KARAFUN_CANVAS.width) * 100}cqw, ${(y / KARAFUN_CANVAS.height) * 100}cqh)`
}

/** One step of a lyric offset, in units of the canvas. */
const LYRIC_STEP_UNITS = 12

/** One step of a lyric offset, in % of the screen's width and height. */
export const LYRIC_STEP = {
  x: (LYRIC_STEP_UNITS / KARAFUN_CANVAS.width) * 100,
  y: (LYRIC_STEP_UNITS / KARAFUN_CANVAS.height) * 100,
} as const

/** CSS `transform` for lyrics with an offset. Unlike on the canvas, positive is up. */
export const lyricsTranslate = (x: number, y: number) =>
  canvasTranslate(x * LYRIC_STEP_UNITS, -y * LYRIC_STEP_UNITS)

const mixNumber = (from: number, to: number, done: number) => from + (to - from) * done

/** Mixes the colors that {@link kfnColor} writes. */
export function mixColor(from: string, to: string, done: number): string {
  const [a, b] = [parseColor(from), parseColor(to)]
  if (!a || !b) return to
  const mix = (key: 'r' | 'g' | 'b') => Math.round(mixNumber(a[key], b[key], done))
  return cssRgb({ r: mix('r'), g: mix('g'), b: mix('b') }, mixNumber(a.alpha, b.alpha, done))
}

/** Index of the keyframe in effect at `timeMs`, of keyframes in order of time; -1 before the first. */
export const indexAt = (frames: readonly Keyframe<unknown>[], timeMs: number): number =>
  frames.findLastIndex((frame) => frame.startMs <= timeMs)

/** The share of its time that the change to `frame` has had at `timeMs`: 0 to 1. */
export const changeTime = (frame: Keyframe<unknown> | undefined, timeMs: number): number =>
  frame?.transitionMs ? clamp((timeMs - frame.startMs) / frame.transitionMs) : 1

/** Whether a value is on its way to the next one at `timeMs`. */
export const isChanging = (frames: readonly Keyframe<unknown>[], timeMs: number): boolean =>
  changeTime(frames[indexAt(frames, timeMs)], timeMs) < 1

/**
 * CSS `will-change` for something that these tracks move: on a layer of its
 * own, so not every step draws it again. Only while it moves, as such a layer
 * stays blurry when it grows.
 */
export const willChangeFor = (timeMs: number, ...tracks: (readonly Keyframe<number>[])[]) =>
  tracks.some((frames) => isChanging(frames, timeMs)) ? 'transform' : 'auto'

/**
 * The value at `timeMs` of a track: keyframes in order of time, the first with
 * a value from the start (see {@link still}). A change starts from the value of
 * that moment, also when the last change wasn't done yet.
 */
export function valueAt<T>(frames: readonly Keyframe<T>[], timeMs: number): T {
  const during = (index: number, ms: number): T => {
    const frame = frames[index]!
    const time = changeTime(frame, ms)
    return frame.mix && time < 1
      ? frame.mix(during(index - 1, frame.startMs), frame.value, frame.curve(time))
      : frame.value
  }
  return during(Math.max(0, indexAt(frames, timeMs)), timeMs)
}

type Step<T> = Pick<Keyframe<T>, 'value' | 'mix'> & { transitionS?: number; curve?: Curve }

/**
 * Build a keyframe track: the initial value at time 0, then one keyframe per
 * animation action that `pick` understands. KaraFun gives the start of an
 * animation in hundredths of a second, but its length in seconds.
 */
export function buildTrack<T>(
  initial: T,
  animations: readonly Animation[],
  globalShiftCs: number,
  pick: (action: AnimAction) => Step<T> | undefined,
): Keyframe<T>[] {
  const frames = still(initial)
  for (const anim of animations) {
    for (const action of anim.actions) {
      const step = pick(action)
      if (!step) continue
      frames.push({
        startMs: Math.max(0, (anim.timeCs + globalShiftCs) * 10),
        value: step.value,
        transitionMs: Math.max(0, (step.transitionS ?? 0) * 1000),
        curve: step.curve ?? curveFor('Linear'),
        mix: step.mix,
      })
    }
  }
  return frames.sort((a, b) => a.startMs - b.startMs)
}

/** `ChgColX:TargetColor=#RRGGBBAA,FadeTime=seconds` → a CSS color step. */
export function colorStep(action: AnimAction, type: string, fallback: string): Step<string> | undefined {
  if (action.type !== type) return undefined
  return {
    value: kfnColor(action.params.TargetColor, fallback),
    transitionS: float(action.params.FadeTime),
    mix: mixColor,
  }
}

/** `ChgFloatX:TargetFloat=n,TransTime=seconds,TransType=...` → a number step. */
export function floatStep(action: AnimAction, type: string): Step<number> | undefined {
  if (action.type !== type) return undefined
  return {
    value: float(action.params.TargetFloat),
    transitionS: float(action.params.TransTime),
    curve: curveFor(action.params.TransType),
    mix: mixNumber,
  }
}

export interface ImageColor {
  /** 0..1, from the color's alpha. */
  opacity: number
  /** CSS color to multiply the image with, or null for white (no tint). */
  tint: string | null
}

/** The picture color → opacity plus optional multiply tint. */
export function imageColor(value: string | undefined): ImageColor {
  const c = parseColor(value)
  if (!c) return { opacity: 1, tint: null }
  const white = c.r === 255 && c.g === 255 && c.b === 255
  return { opacity: c.alpha, tint: white ? null : `rgb(${c.r} ${c.g} ${c.b})` }
}

/** How a new background picture comes in. */
export type TransitionKind =
  | 'cut'
  | 'crossfade'
  | 'slide-left'
  | 'slide-right'
  | 'slide-up'
  | 'slide-down'
  | 'wipe-left'
  | 'wipe-right'
  | 'wipe-up'
  | 'wipe-down'
  | 'zoom-in'
  | 'zoom-in-fade'
  | 'zoom-out'
  | 'zoom-out-fade'

/** KaraFun `ChgBgImg` `Effect` names → transition; unknown names crossfade. */
const TRANSITIONS: [RegExp, TransitionKind][] = [
  [/^(NoTransition)?$/i, 'cut'],
  [/^AlphaBlending$/i, 'crossfade'],
  // `MoveLeft`: the new picture moves in leftwards, from the right edge.
  [/^Move ?Left$/i, 'slide-left'],
  [/^Move ?Right$/i, 'slide-right'],
  [/^Move ?(Top|Up)$/i, 'slide-up'],
  [/^Move ?(Bottom|Down)$/i, 'slide-down'],
  [/^Wipe ?Left$/i, 'wipe-left'],
  [/^Wipe ?Right$/i, 'wipe-right'],
  [/^Wipe ?(Top|Up)$/i, 'wipe-up'],
  [/^Wipe ?(Bottom|Down)$/i, 'wipe-down'],
  // `ZoomIn`: the new picture grows to full size; `ZoomOut`: it shrinks down to it. `…Fade` also fades it in.
  [/^ZoomIn$/i, 'zoom-in'],
  [/^ZoomInFade$/i, 'zoom-in-fade'],
  [/^ZoomOut$/i, 'zoom-out'],
  [/^ZoomOutFade$/i, 'zoom-out-fade'],
]

/** The transition for a KaraFun `ChgBgImg` `Effect` name. */
export function transitionKind(effect: string | undefined): TransitionKind {
  return TRANSITIONS.find(([pattern]) => pattern.test(effect?.trim() ?? ''))?.[1] ?? 'crossfade'
}

/** How lyric lines move: scroll up (the usual), scroll down, or stand still a page at a time. */
export type LineMotion = 'up' | 'down' | 'still'

/**
 * KaraFun `Trajectory` name → line motion; unsupported ones (e.g. `CrazyCircles`) scroll up, and so do
 * all of them when the room's setting overrides the song.
 */
export function lineMotion(trajectory: Trajectory | undefined, mode: MotionMode): LineMotion {
  if (mode === 'up') return 'up'
  if (/^PlainTopToBottom$/i.test(trajectory?.name ?? '')) return 'down'
  if (/^Still$/i.test(trajectory?.name ?? '')) return 'still'
  return 'up'
}

/** How fast a trajectory scrolls. Those we show as plain scrolling have a speed of their own kind, so they get the usual one. */
export const scrollSpeed = ({ name, speed }: Trajectory): number => (/^Plain/i.test(name) ? speed : 1)

export interface SelTextEffect {
  /** e.g. `LittleShake`, `JumpOneTime`; `NoEffect` for none. */
  name: string
  /** First `*` parameter, clamped to a sensible range. */
  intensity: number
}

export const NO_SEL_TEXT_EFFECT: SelTextEffect = { name: 'NoEffect', intensity: 1 }

/** `LittleShake*8.000000*1.000000*...` → name and intensity; empty or `NoEffect` → {@link NO_SEL_TEXT_EFFECT}. */
export function selTextEffect(raw: string | undefined): SelTextEffect {
  const { name, factor } = nameAndFactor(raw, 3)
  if (!name || name === NO_SEL_TEXT_EFFECT.name) return NO_SEL_TEXT_EFFECT
  return { name, intensity: factor }
}

const PUSH_MS = 500

/** Where a pushed syllable is, in em from its place, and its size. */
export interface Push {
  x: number
  y: number
  scale: number
}

/**
 * Where `PushOneTime` has pushed a syllable, `sinceMs` after its start: down, to
 * the right and a bit smaller, and back. Undefined when it is in place. Measured
 * in KaraFun: it takes the same time for every syllable, however short, so the
 * next one often starts while this one is on its way back.
 */
export function pushAt(sinceMs: number, intensity: number): Push | undefined {
  if (sinceMs <= 0 || sinceMs >= PUSH_MS) return undefined
  const push = Math.sin((Math.PI * sinceMs) / PUSH_MS) * intensity
  return { x: 0.5 * push, y: 0.65 * push, scale: 1 - 0.06 * push }
}

/** Fonts that are heavy by themselves: where one isn't installed, the text falls back to bold Arial, not regular. */
const HEAVY_FONT = /\b(black|impact)\b/i

/** CSS `font-weight` of lyrics; the room's setting can make all of them bold. */
export const fontWeight = (
  { bold, fontFamily }: Pick<LyricsStyle, 'bold' | 'fontFamily'>,
  mode: TextWeight,
): 'bold' | 'normal' => (bold || mode === 'bold' || HEAVY_FONT.test(fontFamily) ? 'bold' : 'normal')
