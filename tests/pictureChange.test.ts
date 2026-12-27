import { describe, expect, it } from 'vitest'
import { buildKfn, songIniText } from '../src/kfn/buildKfn'
import { changeTime, curveFor, pictureLayers } from '../src/kfn/pictureChange'
import { loadSong } from '../src/kfn/song'
import { KfnEntryType, parseKfn } from '../src/kfn/parseKfn'

/** Pictures a.jpg, then `to` with `effect` from 10 s to 14 s, then c.jpg at 20 s. */
function pictures(effect: string, to = 'b.jpg') {
  const ini = songIniText({
    musicFile: 'm.mp3',
    backgroundImage: 'a.jpg',
    texts: ['x'],
    syncs: [1],
    backgroundAnims: [
      `1000|ChgBgImg:LibImage=${to},Effect=${effect},TransitionTime=4,TransType=Linear`,
      '2000|ChgBgImg:LibImage=c.jpg,Effect=NoTransition,TransitionTime=0,TransType=Linear',
    ],
  })
  const entry = (name: string, type: number, data = new Uint8Array(1)) => ({ name, type, data })
  const kfn = buildKfn({
    header: {},
    entries: [
      ...['a.jpg', 'b.jpg', 'c.jpg'].map((name) => entry(name, KfnEntryType.Image)),
      entry('Song.ini', KfnEntryType.SongIni, new TextEncoder().encode(ini)),
    ],
  })
  return loadSong(parseKfn(kfn)).backdrop.image
}

/** The old and the new picture `seconds` into the change. */
function during(effect: string, seconds: number, to?: string) {
  const image = pictures(effect, to)
  const layers = pictureLayers(image, 1, changeTime(image, 1, 10_000 + seconds * 1000))
  return layers.slice(0, 2).map(({ entry, style }) => [entry.name, style.transform, style.opacity])
}

describe('picture changes', () => {
  it('slides move the old picture out with the new one right behind it', () => {
    expect(during('MoveTop', 1)).toEqual([
      ['a.jpg', 'translate(0%, -25%)', 1],
      ['b.jpg', 'translate(0%, 75%)', 1],
    ])
    expect(during('MoveRight', 1)).toEqual([
      ['a.jpg', 'translate(25%, 0%)', 1],
      ['b.jpg', 'translate(-75%, 0%)', 1],
    ])
  })

  it('zooms into the old picture, then back out to the new one', () => {
    expect(during('ZoomIn', 1)).toEqual([
      ['a.jpg', 'scale(7.25)', 1],
      ['b.jpg', undefined, 0],
    ])
    expect(during('ZoomIn', 3)).toEqual([
      ['a.jpg', undefined, 0],
      ['b.jpg', 'scale(7.25)', 1],
    ])
  })

  it('shrinks the old picture away and grows the new one, through black with …Fade', () => {
    expect(during('ZoomOut', 1)[0]).toEqual(['a.jpg', 'scale(0.5)', 1])
    expect(during('ZoomOutFade', 1)[0]).toEqual(['a.jpg', 'scale(0.5)', 0.5])
    expect(during('ZoomOutFade', 3)[1]).toEqual(['b.jpg', 'scale(0.5)', 0.5])
    expect(during('ZoomInFade', 3)[1]).toEqual(['b.jpg', 'scale(7.25)', 0.5])
  })

  it('leaves out the blurred sides only while a picture is zoomed in far', () => {
    const image = pictures('ZoomIn')
    const sides = (seconds: number) =>
      pictureLayers(image, 1, changeTime(image, 1, 10_000 + seconds * 1000)).map(
        ({ style }) => style['--sides'],
      )
    expect(sides(0.5)).toEqual([undefined, undefined, undefined])
    expect(sides(1.5)).toEqual(['none', undefined, undefined])
    expect(sides(2.5)).toEqual([undefined, 'none', undefined])
  })

  it('moves a picture that is changed to itself', () => {
    expect(during('MoveTop', 2, 'a.jpg')).toEqual([
      ['a.jpg', 'translate(0%, -50%)', 1],
      ['a.jpg', 'translate(0%, 50%)', 1],
    ])
  })

  it('fades the new picture in over the old one', () => {
    expect(during('AlphaBlending', 1)).toEqual([
      ['a.jpg', undefined, 1],
      ['b.jpg', undefined, 0.25],
    ])
  })

  it('shows only the new picture when the change is over, with the next one ready', () => {
    const image = pictures('ZoomIn')
    const layers = pictureLayers(image, 1, changeTime(image, 1, 15_000))
    expect(layers.map(({ entry, style }) => [entry.name, style])).toEqual([
      ['a.jpg', { opacity: 0 }],
      ['b.jpg', { opacity: 1 }],
      ['c.jpg', { opacity: 0 }],
    ])
  })

  it('shows the first picture from the start', () => {
    const image = pictures('ZoomIn')
    expect(pictureLayers(image, 0, changeTime(image, 0, 0))[0]!.style).toEqual({ opacity: 1 })
  })
})

describe('curveFor', () => {
  it('starts at 0 and ends at 1', () => {
    for (const type of ['Linear', 'Smooth', 'Bend1', 'Bounce3', undefined]) {
      expect(curveFor(type)(0)).toBeCloseTo(0)
      expect(curveFor(type)(1)).toBeCloseTo(1)
    }
  })
})
