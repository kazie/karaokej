/** How far along a change is (0 to 1, or past it for a moment) after a share of its time. */
export type Curve = (time: number) => number

interface NamedCurve {
  curve: Curve
  /** The same as a CSS easing function. Not `linear()` where a simple one will do, as older TV browsers lack it. */
  css: string
}

/** A curve as CSS, in enough straight pieces to look smooth. */
function toCss(curve: Curve): string {
  const steps = 60
  return `linear(${Array.from({ length: steps + 1 }, (_, i) => +curve(i / steps).toFixed(3)).join(', ')})`
}

const LINEAR: NamedCurve = { curve: (t) => t, css: 'linear' }
const SMOOTH: NamedCurve = {
  curve: (t) => (1 - Math.cos(Math.PI * t)) / 2,
  css: 'cubic-bezier(0.37, 0, 0.63, 1)',
}
/** `Falling` and `FallingBouncing`: faster and faster. A guess, so it never goes past the end. */
const FALLING: NamedCurve = { curve: (t) => t * t, css: 'cubic-bezier(0.11, 0, 0.5, 0)' }

const withCss = (curve: Curve): NamedCurve => ({ curve, css: toCss(curve) })

/** A steady change with a wave on top, so it swings back and forth. */
const bend = (halfWaves: number, size: number) => withCss((t) => t + size * Math.sin(Math.PI * halfWaves * t))

/** That many bounces on top of a steady change, the last one past the end. */
const bounce = (bounces: number) => withCss((t) => t + Math.abs(Math.sin(Math.PI * bounces * t)) / bounces)

/**
 * By `TransType` in lower case. Bend 1, 3 and 5 and Bounce 3 and 5 are
 * measured in KaraFun. Bend 2 and 4 are guesses in between, with an even
 * number of half waves so they don't go past the end.
 */
const CURVES = new Map<string, NamedCurve>([
  ['linear', LINEAR],
  ['smooth', SMOOTH],
  ['falling', FALLING],
  ['fallingbouncing', FALLING],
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

const namedCurve = (transType = ''): NamedCurve => CURVES.get(transType.toLowerCase()) ?? SMOOTH

/** The curve for a KaraFun `TransType`. */
export const curveFor = (transType: string | undefined): Curve => namedCurve(transType).curve

/** The CSS easing function for a KaraFun `TransType`. */
export const easingFor = (transType: string | undefined): string => namedCurve(transType).css
