import { clamp, type Keyframe, type TransitionKind } from './effects'
import type { BackdropPicture } from './song'

/** How one picture looks at a moment of a change. */
export interface PictureStyle {
  opacity: number
  transform?: string
  clipPath?: string
  willChange?: 'transform'
  /** `none` leaves the copy behind the picture sharp; see {@link MAX_BLURRED_SCALE}. */
  '--blur'?: 'none'
}

/** Both pictures at a moment of a change; the new one is on top. */
interface Pair {
  old: PictureStyle
  new: PictureStyle
}

const HIDDEN: PictureStyle = { opacity: 0 }
const SHOWN: PictureStyle = { opacity: 1 }

/**
 * As in KaraFun, the old picture fades out while the new one fades in, so it
 * gets a bit darker halfway, and a bounce past the end starts over, so the old
 * picture is back for a moment.
 */
function crossfade(done: number): Pair {
  const share = done > 1 ? done - 1 : done
  return { old: { opacity: 1 - share }, new: { opacity: share } }
}

/**
 * The new picture follows right behind the old one. They usually meet between
 * two pixels, where a thin line would show. Measured in Chromium, it takes two
 * things to prevent that: with a GPU, the old picture staying 2 px back, under
 * the new one; without a GPU, a layer for each.
 */
const slide =
  (axis: 'X' | 'Y', sign: 1 | -1) =>
  (done: number): Pair => {
    const at = (distance: string): PictureStyle => ({
      opacity: 1,
      willChange: 'transform',
      transform: `translate${axis}(calc(${sign} * ${distance}))`,
    })
    return { old: at(`max(0%, ${done * 100}% - 2px)`), new: at(`${(done - 1) * 100}%`) }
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

/** Zoomed in more than this, the blur is far too heavy to draw, and most pictures cover the copy behind them. */
const MAX_BLURRED_SCALE = 3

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
      ...(Math.abs(size(away)) > MAX_BLURRED_SCALE && { '--blur': 'none' }),
    })
    return done < 0.5 ? { old: at(2 * done), new: HIDDEN } : { old: HIDDEN, new: at(2 - 2 * done) }
  }

// Measured in KaraFun. A change that goes past its end can make the size negative, which turns the picture upside down.
const zoomIn = (away: number) => 1 + 50 * away ** 3
const zoomOut = (away: number) => 1 - away

/** Both pictures when a change is `done` (0 to 1, or past it for a moment). */
const CHANGES: Record<TransitionKind, (done: number) => Pair> = {
  cut: () => ({ old: HIDDEN, new: SHOWN }),
  crossfade,
  'slide-left': slide('X', -1),
  'slide-right': slide('X', 1),
  'slide-up': slide('Y', -1),
  'slide-down': slide('Y', 1),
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

/**
 * How to show the pictures around picture `index`, whose change has had `time`
 * (0 to 1) of its time: the old one, the new one, and the next one, hidden but
 * loaded. `index` tells apart a change from a picture to that same picture.
 */
export function pictureLayers(pictures: Pictures, index: number, time: number) {
  const frame = pictures[index]
  const pair = CHANGES[(time < 1 && frame?.value?.transition) || 'cut'](frame?.curve(time) ?? 1)
  return [
    { index: index - 1, style: pair.old },
    { index, style: pair.new },
    { index: index + 1, style: HIDDEN },
  ].flatMap((layer) => {
    const entry = pictures[layer.index]?.value?.entry
    return entry ? [{ ...layer, entry }] : []
  })
}
