import { computed, type ComputedRef } from 'vue'
import { valueAt, type Keyframe } from '../kfn/effects'

/**
 * Reads the current song position in ms. Components get this function rather
 * than the time itself: a prop that changes every frame would re-render the
 * whole component every frame, while reading the clock inside a computed only
 * re-runs that computed.
 */
export type Clock = () => number

/**
 * A track's value now (see {@link valueAt}). It follows the song, also
 * when that is paused or jumps, and only changes every frame during a change.
 */
export const useValue = <T>(frames: () => readonly Keyframe<T>[], clock: Clock): ComputedRef<T> =>
  computed(() => valueAt(frames(), clock()))
