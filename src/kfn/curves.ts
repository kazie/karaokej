/** How far along a change is (0 to 1, or past it for a moment) after a share of its time. */
export type Curve = (time: number) => number

const linear: Curve = (t) => t
const smooth: Curve = (t) => (1 - Math.cos(Math.PI * t)) / 2
/** `Falling` and `FallingBouncing`: faster and faster. A guess, so it never goes past the end. */
const falling: Curve = (t) => t * t

/** A steady change with a wave on top, so it swings back and forth. */
const bend =
  (halfWaves: number, size: number): Curve =>
  (t) =>
    t + size * Math.sin(Math.PI * halfWaves * t)

/** That many bounces on top of a steady change, the last one past the end. */
const bounce =
  (bounces: number): Curve =>
  (t) =>
    t + Math.abs(Math.sin(Math.PI * bounces * t)) / bounces

/**
 * By `TransType` in lower case. Bend 1, 3 and 5 and Bounce 3 and 5 are
 * measured in KaraFun. Bend 2 and 4 are guesses in between, with an even
 * number of half waves so they don't go past the end.
 */
const CURVES = new Map<string, Curve>([
  ['linear', linear],
  ['smooth', smooth],
  ['falling', falling],
  ['fallingbouncing', falling],
  ['bend1', bend(2, 0.24)],
  ['bend2', bend(4, 0.15)],
  ['bend3', bend(5, 0.13)],
  ['bend4', bend(8, 0.11)],
  ['bend5', bend(10, 0.1)],
  ['bounce1', bounce(1)],
  ['bounce2', bounce(2)],
  ['bounce3', bounce(3)],
  ['bounce4', bounce(4)],
  ['bounce5', bounce(5)],
])

/** The curve for a KaraFun `TransType`. */
export const curveFor = (transType = ''): Curve => CURVES.get(transType.toLowerCase()) ?? smooth
