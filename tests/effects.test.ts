import { describe, expect, it } from 'vitest'
import {
  buildTrack,
  floatStep,
  fontWeight,
  imageColor,
  isChanging,
  lineMotion,
  mixColor,
  transitionKind,
  NO_SEL_TEXT_EFFECT,
  pushAt,
  scrollSpeed,
  selTextEffect,
  still,
  valueAt,
} from '../src/kfn/effects'
import { curveFor } from '../src/kfn/curves'
import { parseAnimation } from '../src/kfn/parseSongIni'

const depth = (value: number, seconds: number, transType = 'Linear') =>
  `ChgFloatDepth:TargetFloat=${value},TransTime=${seconds},TransType=${transType}`
const depthTrack = (...anims: string[]) =>
  buildTrack(
    10,
    anims.map((text) => parseAnimation(text)!),
    0,
    (a) => floatStep(a, 'ChgFloatDepth'),
  )
/** 10, then to 20 from 1 s, back to 0 from 3 s, before that is done, and 5 at 9 s. */
const numbers = depthTrack(`100|${depth(20, 4)}`, `300|${depth(0, 1)}`, `900|${depth(5, 0)}`)

describe('valueAt', () => {
  it('holds each value until the next one starts, and changes at once when it cannot be mixed', () => {
    const names = [...still('a'), { ...still('b')[0]!, startMs: 1000, transitionMs: 500 }]
    expect([-1, 0, 999, 1000, 1e9].map((ms) => valueAt(names, ms))).toEqual(['a', 'a', 'a', 'b', 'b'])
  })

  it('moves to a new value over the time it asks for', () => {
    expect([999, 1000, 2000].map((ms) => valueAt(numbers, ms))).toEqual([10, 10, 12.5])
    expect([4000, 8999, 9000].map((ms) => valueAt(numbers, ms))).toEqual([0, 0, 5])
  })

  it('starts from where the last change was when it is not done yet', () => {
    expect([3000, 3500].map((ms) => valueAt(numbers, ms))).toEqual([15, 7.5])
  })

  it('follows the curve, also past the end', () => {
    const bounce = depthTrack(`0|${depth(20, 1, 'Bounce3')}`)
    expect(valueAt(bounce, 860)).toBeCloseTo(21.8, 0)
  })
})

describe('isChanging', () => {
  it('is true only while a value is on its way', () => {
    expect([0, 999, 1000, 2999, 3000, 3999, 4000, 9000].filter((ms) => isChanging(numbers, ms))).toEqual([
      1000, 2999, 3000, 3999,
    ])
  })
})

describe('mixColor', () => {
  it('mixes colors and their transparency', () => {
    expect(mixColor('rgb(0 0 0)', 'rgb(255 100 0 / 0)', 0.5)).toBe('rgb(128 50 0 / 0.5)')
  })
})

describe('buildTrack', () => {
  it('turns starts in cs and lengths in seconds into sorted keyframes in ms, with the global shift applied', () => {
    const anims = [
      parseAnimation('500|ChgFloatDepth:TargetFloat=-2,TransTime=0.3,TransType=Linear')!,
      parseAnimation(
        '100|ChgFloatDepth:TargetFloat=-1,TransTime=0,TransType=FallingBouncing|ChgColColor:TargetColor=#FFFFFF,FadeTime=0',
      )!,
    ]
    const track = buildTrack(0, anims, 10, (a) => floatStep(a, 'ChgFloatDepth'))
    expect(track.map((f) => [f.startMs, f.value, f.transitionMs])).toEqual([
      [0, 0, 0],
      [1100, -1, 0],
      [5100, -2, 300],
    ])
    expect(track[1]!.curve).toBe(curveFor('FallingBouncing'))
  })
})

describe('fontWeight', () => {
  const plain = { bold: false, fontFamily: 'Arial' }

  it('follows the song, unless the room wants all lyrics bold', () => {
    expect(fontWeight(plain, 'song')).toBe('normal')
    expect(fontWeight({ ...plain, bold: true }, 'song')).toBe('bold')
    expect(fontWeight(plain, 'bold')).toBe('bold')
  })

  it('keeps heavy fonts heavy where they are not installed', () => {
    expect(fontWeight({ ...plain, fontFamily: 'Arial Black' }, 'song')).toBe('bold')
    expect(fontWeight({ ...plain, fontFamily: 'Impact' }, 'song')).toBe('bold')
  })
})

describe('pushAt', () => {
  it('pushes a syllable away and back in half a second', () => {
    expect([-1, 0, 500, 5000].map((ms) => pushAt(ms, 1))).toEqual(Array(4).fill(undefined))
    expect(pushAt(250, 1)).toEqual({ x: 0.5, y: 0.65, scale: 0.94 })
  })

  it('pushes further with a higher intensity', () => {
    expect(pushAt(250, 2)).toEqual({ x: 1, y: 1.3, scale: 0.88 })
  })
})

describe('imageColor / selTextEffect', () => {
  it('reads opacity and tint from #RRGGBBAA', () => {
    expect(imageColor('#FFFFFFFF')).toEqual({ opacity: 1, tint: null })
    expect(imageColor('#FFFFFF80').opacity).toBeCloseTo(0.502, 2)
    expect(imageColor('#FF000080').tint).toBe('rgb(255 0 0)')
    expect(imageColor('junk')).toEqual({ opacity: 1, tint: null })
  })

  it('reads the effect name and clamps its intensity', () => {
    expect(selTextEffect('LittleShake*8.000000*1.000000*1*1')).toEqual({ name: 'LittleShake', intensity: 3 })
    expect(selTextEffect('JumpOneTime*2.000000')).toEqual({ name: 'JumpOneTime', intensity: 2 })
    expect(selTextEffect('')).toBe(NO_SEL_TEXT_EFFECT)
    expect(selTextEffect('NoEffect*1.000000*1.000000*1*1')).toBe(NO_SEL_TEXT_EFFECT)
  })
})

describe('lineMotion', () => {
  it('maps KaraFun trajectories to how lines move', () => {
    expect(lineMotion({ name: 'PlainBottomToTop', speed: 1 }, 'song')).toBe('up')
    expect(lineMotion({ name: 'PlainTopToBottom', speed: 1 }, 'song')).toBe('down')
    expect(lineMotion({ name: 'Still', speed: 1 }, 'song')).toBe('still')
    expect(lineMotion({ name: 'CrazyCircles', speed: 1 }, 'song')).toBe('up')
    expect(lineMotion(undefined, 'song')).toBe('up')
  })
})

describe('scrollSpeed', () => {
  it('is the speed of trajectories that scroll; others say something else with it', () => {
    expect(scrollSpeed({ name: 'PlainBottomToTop', speed: 0.7 })).toBe(0.7)
    expect(scrollSpeed({ name: 'BackToFront1', speed: 2.8 })).toBe(1)
  })
})

describe('transitionKind', () => {
  it('maps KaraFun picture change effects to transitions', () => {
    expect(transitionKind('NoTransition')).toBe('cut')
    expect(transitionKind(undefined)).toBe('cut')
    expect(transitionKind('AlphaBlending')).toBe('crossfade')
    expect(transitionKind('MoveLeft')).toBe('slide-left')
    expect(transitionKind('MoveBottom')).toBe('slide-down')
    expect(transitionKind('MoveTop')).toBe('slide-up')
    expect(transitionKind('ZoomIn')).toBe('zoom-in')
    expect(transitionKind('ZoomInFade')).toBe('zoom-in-fade')
    expect(transitionKind('ZoomOut')).toBe('zoom-out')
    expect(transitionKind('ZoomOutFade')).toBe('zoom-out-fade')
    expect(transitionKind('SomethingNew')).toBe('crossfade')
  })
})
