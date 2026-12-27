import type { Keyframe, TransitionKind } from './effects'
import type { BackdropPicture } from './song'

/** How far along a change is (0 to 1, or past it for a moment) after a share of its time. */
export type Curve = (time: number) => number

const smooth: Curve = (t) => (1 - Math.cos(Math.PI * t)) / 2

const CURVES: [RegExp, Curve][] = [
  [/^linear$/i, (t) => t],
  [/bounc|falling/i, (t) => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2],
  [/^bend/i, (t) => 1 - (1 - t) ** 2],
]

/** The curve for a KaraFun `TransType`. */
export function curveFor(transType: string | undefined): Curve {
  return CURVES.find(([pattern]) => pattern.test(transType ?? ''))?.[1] ?? smooth
}

/** How one picture looks at a moment of a change. */
export interface PictureStyle {
  opacity: number
  transform?: string
  clipPath?: string
  /** `none` hides the blurred sides, which are far too heavy to draw when zoomed in, and off the screen by then. */
  '--sides'?: 'none'
}

/** Both pictures at a moment of a change; the new one is on top. */
interface Pair {
  old: PictureStyle
  new: PictureStyle
}

const HIDDEN: PictureStyle = { opacity: 0 }
const SHOWN: PictureStyle = { opacity: 1 }

const clamp = (n: number) => Math.min(1, Math.max(0, n))

/** The new picture follows right behind the old one, in the direction (x, y). */
const slide =
  (x: number, y: number) =>
  (done: number): Pair => {
    const at = (n: number) => ({ opacity: 1, transform: `translate(${x * n * 100}%, ${y * n * 100}%)` })
    return { old: at(done), new: at(done - 1) }
  }

/** The new picture is uncovered from the edges where `sides` (top, right, bottom, left) is 1. */
const wipe =
  (...sides: [number, number, number, number]) =>
  (done: number): Pair => ({
    old: SHOWN,
    new: {
      opacity: 1,
      clipPath: `inset(${sides.map((side) => `${side * (1 - clamp(done)) * 100}%`).join(' ')})`,
    },
  })

/** Zoomed in more than this, a picture covers the screen without its blurred sides, unless it is very narrow. */
const COVERING = 3

/**
 * The old picture zooms away in the first half, and the new one zooms into
 * place in the second. `size` is for a picture that is `away` from its place:
 * 0 when it is there, 1 halfway through the change.
 */
const zoom =
  (size: (away: number) => number, fade: boolean) =>
  (done: number): Pair => {
    const at = (away: number): PictureStyle => ({
      opacity: fade ? clamp(1 - away) : 1,
      transform: `scale(${size(away)})`,
      ...(Math.abs(size(away)) > COVERING && { '--sides': 'none' }),
    })
    return done < 0.5 ? { old: at(2 * done), new: HIDDEN } : { old: HIDDEN, new: at(2 - 2 * done) }
  }

// Measured in KaraFun. A change that goes past its end can make the size negative, which turns the picture upside down.
const zoomIn = (away: number) => 1 + 50 * away ** 3
const zoomOut = (away: number) => 1 - away

/** Both pictures when a change is `done` (0 to 1, or past it for a moment). */
const CHANGES: Record<TransitionKind, (done: number) => Pair> = {
  cut: () => ({ old: HIDDEN, new: SHOWN }),
  crossfade: (done) => ({ old: SHOWN, new: { opacity: clamp(done) } }),
  'slide-left': slide(-1, 0),
  'slide-right': slide(1, 0),
  'slide-up': slide(0, -1),
  'slide-down': slide(0, 1),
  'wipe-left': wipe(0, 0, 0, 1),
  'wipe-right': wipe(0, 1, 0, 0),
  'wipe-up': wipe(1, 0, 0, 0),
  'wipe-down': wipe(0, 0, 1, 0),
  'zoom-in': zoom(zoomIn, false),
  'zoom-in-fade': zoom(zoomIn, true),
  'zoom-out': zoom(zoomOut, false),
  'zoom-out-fade': zoom(zoomOut, true),
}

type Pictures = readonly Keyframe<BackdropPicture | null>[]

/** The share of its time that the change to picture `index` has had at `timeMs`: 0 to 1. */
export function changeTime(pictures: Pictures, index: number, timeMs: number): number {
  const picture = pictures[index]
  return picture?.transitionMs ? clamp((timeMs - picture.startMs) / picture.transitionMs) : 1
}

/**
 * How to show the pictures around picture `index`, whose change has had `time`
 * (0 to 1) of its time: the old one, the new one, and the next one, hidden but
 * loaded. `index` tells apart a change from a picture to that same picture.
 */
export function pictureLayers(pictures: Pictures, index: number, time: number) {
  const picture = pictures[index]?.value
  const pair = CHANGES[time < 1 && picture ? picture.transition : 'cut'](picture?.curve(time) ?? 1)
  return [
    { index: index - 1, style: pair.old },
    { index, style: pair.new },
    { index: index + 1, style: HIDDEN },
  ].flatMap((layer) => {
    const entry = pictures[layer.index]?.value?.entry
    return entry ? [{ ...layer, entry }] : []
  })
}
