import type { MotionMode } from '../shared/protocol'
import type { SelTextEffect } from './effects'
import type { Trajectory } from './parseSongIni'

/**
 * How words and lines fly in KaraFun, measured from recordings. It draws them
 * through a camera that looks at the middle of the screen: what comes closer
 * grows and moves away from the middle, and what goes further away shrinks
 * towards it.
 */

/** Where the song has taken a syllable. */
export interface SyllableFlight {
  /** It doesn't come back. */
  leaves: boolean
  /** How far it moved, in units of the KaraFun canvas; positive is right and down. */
  x: number
  y: number
  /** Its size, and how far it is from the middle of the screen, relative to where it is in place. */
  scale: number
  /** Its height, relative to its width, while it tips over: 1 upright, 0 flat. */
  tilt: number
  opacity: number
}

const GONE: SyllableFlight = { leaves: true, x: 0, y: 0, scale: 1, tilt: 1, opacity: 0 }

/** How long a hop towards the viewer or away takes, however short the syllable is. */
const HOP_S = 0.5
const hop = (s: number) => Math.sin((Math.PI * s) / HOP_S)
/** Canvas units that a syllable has fallen after `s` seconds, to any side. */
const fallen = (s: number) => 39 * s ** 2

/** Closer to the viewer than this, a syllable is past the camera. */
const CAMERA = 0.95
/** A syllable that leaves its place is gone after this, and fades out just before. */
const GONE_S = 1.95
const FADE_S = 0.35

interface Move {
  x?: number
  y?: number
  /** How far it came towards the viewer: 1 is all the way to the camera, and below 0 is further away. */
  depth?: number
  tilt?: number
}

/** `SelTextEffect` name → where a syllable is `s` seconds after its start, at intensity `k`. */
const MOVES: Record<string, { leaves?: true; at(s: number, k: number): Move }> = {
  JumpOneTime: { at: (s, k) => ({ depth: 0.09 * k * hop(s) }) },
  PushOneTime: { at: (s, k) => ({ depth: -0.075 * k * hop(s) }) },
  ZoomIn: { leaves: true, at: (s, k) => ({ depth: 0.86 * k * s }) },
  ZoomOutAndIn: { leaves: true, at: (s, k) => ({ depth: k * s * (2.33 * s - 0.81) }) },
  MoveLeft: { leaves: true, at: (s, k) => ({ x: -k * fallen(s) }) },
  MoveRight: { leaves: true, at: (s, k) => ({ x: k * fallen(s) }) },
  MoveBottom: { leaves: true, at: (s, k) => ({ y: k * fallen(s) }) },
  MoveBottomLeft: { leaves: true, at: (s, k) => ({ x: -k * fallen(s), y: k * fallen(s) }) },
  // Tips over backwards like a target, faster and faster, and is gone once it lies flat.
  Shoot: { leaves: true, at: (s, k) => ({ tilt: Math.cos(Math.min(Math.PI / 2, 4.8 * k * s ** 2)) }) },
}

/** Whether a syllable flies with this effect. `LittleShake` doesn't: in KaraFun it is too small to see. */
export const flies = ({ name }: SelTextEffect): boolean => Object.hasOwn(MOVES, name)

/** Where `effect` has taken a syllable `sinceMs` after its start; undefined when it is in place. */
export function syllableFlight(effect: SelTextEffect, sinceMs: number): SyllableFlight | undefined {
  if (sinceMs <= 0 || !flies(effect)) return undefined
  const { leaves = false, at } = MOVES[effect.name]!
  const s = sinceMs / 1000
  if (!leaves && s >= HOP_S) return undefined

  const { x = 0, y = 0, depth = 0, tilt = 1 } = at(s, effect.intensity)
  if (leaves && (s >= GONE_S || depth >= CAMERA || tilt < 0.01)) return GONE
  const opacity = leaves ? Math.min(1, (GONE_S - s) / FADE_S) : 1
  return { leaves, x, y, scale: 1 / (1 - depth), tilt, opacity }
}

/** Where a line is that flies, from the middle of the screen in % of its size, before `scale` enlarges that too. */
export interface LineSpot {
  x: number
  y: number
  scale: number
}

/** Radians per second, and when a line starts its first circle. */
const TURN = 3.32
const FIRST_TURN_S = -4.95
/** Before this, a line that circles would be behind the viewer. It is below the screen by then. */
const NEAREST_S = -5

/** How long (seconds, at the usual speed) a line that flies shows before and after the average time of its syllables. */
export const FLIGHT_S = { before: 6.5, after: 5 } as const

/** `Trajectory` name → where a line is `s` seconds (at the usual speed) after the average time of its syllables. */
const LINE_FLIGHTS = {
  /** In circles into the distance. */
  CrazyCircles(s: number): LineSpot {
    s = Math.max(NEAREST_S, s)
    const angle = TURN * (s - FIRST_TURN_S)
    return {
      x: 6.1 * Math.cos(angle),
      y: -3 - 9.5 * s - 8.1 * Math.sin(angle),
      scale: 1 / (1 + 0.169 * s),
    }
  },
  /** From the distance past the viewer. */
  BackToFront1: (s: number): LineSpot => ({ x: 0, y: -6.3 - 2.7 * s, scale: 1 / (0.846 - 0.075 * s) }),
}
export type LineFlight = keyof typeof LINE_FLIGHTS

/** How lines fly with this trajectory, if they do, and the room's setting lets them. */
export const flightOf = ({ name }: Trajectory, mode: MotionMode): LineFlight | undefined =>
  mode === 'song' && Object.hasOwn(LINE_FLIGHTS, name) ? (name as LineFlight) : undefined

/** Where a line is on its flight, `s` seconds (at the usual speed) after the average time of its syllables. */
export const lineFlight = (flight: LineFlight, s: number): LineSpot =>
  LINE_FLIGHTS[flight](Math.max(-FLIGHT_S.before, Math.min(FLIGHT_S.after, s)))
