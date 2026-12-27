import { describe, expect, it } from 'vitest'
import { buildKfn, songIniText } from '../src/kfn/buildKfn'
import { changeTime } from '../src/kfn/effects'
import { pictureLayers } from '../src/kfn/pictureChange'
import { loadSong } from '../src/kfn/song'
import { KfnEntryType, parseKfn } from '../src/kfn/parseKfn'

/** Pictures a.jpg, then `to` with `effect` from 10 s to 14 s, then c.jpg, fading in for 4 s from `cAt` (s). */
function pictures(effect: string, to = 'b.jpg', curve = 'Linear', cAt = 20) {
  const ini = songIniText({
    musicFile: 'm.mp3',
    backgroundImage: 'a.jpg',
    texts: ['x'],
    syncs: [1],
    backgroundAnims: [
      `1000|ChgBgImg:LibImage=${to},Effect=${effect},TransitionTime=4,TransType=${curve}`,
      `${cAt * 100}|ChgBgImg:LibImage=c.jpg,Effect=AlphaBlending,TransitionTime=4,TransType=Linear`,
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
function during(effect: string, seconds: number, to?: string, curve?: string) {
  const image = pictures(effect, to, curve)
  const layers = pictureLayers(image, 1, changeTime(image[1], 10_000 + seconds * 1000))
  return layers.slice(0, 2).map(({ entry, style }) => [entry.name, style.transform, style.opacity])
}

describe('picture changes', () => {
  it('slides move the old picture out with the new one right behind it', () => {
    expect(during('MoveTop', 1)).toEqual([
      ['a.jpg', 'translateY(calc(-1 * max(0%, 25% - 2px)))', 1],
      ['b.jpg', 'translateY(calc(-1 * -75%))', 1],
    ])
    expect(during('MoveRight', 1)).toEqual([
      ['a.jpg', 'translateX(calc(1 * max(0%, 25% - 2px)))', 1],
      ['b.jpg', 'translateX(calc(1 * -75%))', 1],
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

  it('leaves the copy behind a picture sharp only while it is zoomed in far', () => {
    const image = pictures('ZoomIn')
    const blur = (seconds: number) =>
      pictureLayers(image, 1, changeTime(image[1], 10_000 + seconds * 1000)).map(
        ({ style }) => style['--blur'],
      )
    expect(blur(0.5)).toEqual([undefined, undefined, undefined])
    expect(blur(1.5)).toEqual(['none', undefined, undefined])
    expect(blur(2.5)).toEqual([undefined, 'none', undefined])
  })

  it('moves a picture that is changed to itself', () => {
    const styles = (to: string) => during('MoveTop', 2, to).map(([, ...style]) => style)
    expect(styles('a.jpg')).toEqual(styles('b.jpg'))
  })

  it('fades the old picture out as the new one fades in', () => {
    expect(during('AlphaBlending', 1)).toEqual([
      ['a.jpg', undefined, 0.75],
      ['b.jpg', undefined, 0.25],
    ])
  })

  it('starts a change that comes early from the previous picture alone, as in KaraFun', () => {
    const image = pictures('AlphaBlending', 'b.jpg', 'Linear', 12)
    const layers = pictureLayers(image, 2, changeTime(image[2], 13_000))
    expect(layers.map(({ entry, style }) => [entry.name, style.opacity])).toEqual([
      ['b.jpg', 0.75],
      ['c.jpg', 0.25],
    ])
  })

  it('turns the new picture upside down when a zoom bounces past the end, as in KaraFun', () => {
    // Bounce3 is at 118% after 86% of the time.
    const [, bounced] = during('ZoomIn', 0.86 * 4, 'b.jpg', 'Bounce3')
    expect(bounced![0]).toBe('b.jpg')
    expect(bounced![1]).toMatch(/^scale\(-1\.4/)
  })

  it('shows the old picture again when a crossfade bounces past the end, as in KaraFun', () => {
    // Bounce5 is at 110% after 90% of the time, which starts over at 10%.
    const [old, bounced] = during('AlphaBlending', 0.9 * 4, 'b.jpg', 'Bounce5')
    expect(old![2]).toBeCloseTo(0.9)
    expect(bounced![2]).toBeCloseTo(0.1)
  })

  it('shows only the new picture when the change is over, with the next one ready', () => {
    const image = pictures('ZoomIn')
    const layers = pictureLayers(image, 1, changeTime(image[1], 15_000))
    expect(layers.map(({ entry, style }) => [entry.name, style])).toEqual([
      ['a.jpg', { opacity: 0 }],
      ['b.jpg', { opacity: 1 }],
      ['c.jpg', { opacity: 0 }],
    ])
  })

  it('shows the first picture from the start', () => {
    const image = pictures('ZoomIn')
    expect(pictureLayers(image, 0, changeTime(image[0], 0))[0]!.style).toEqual({ opacity: 1 })
  })
})
