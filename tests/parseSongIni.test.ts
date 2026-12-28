import { describe, expect, it } from 'vitest'
import { songIniText } from '../src/kfn/buildKfn'
import {
  DEFAULT_FRAME_WIDTH,
  cssRgb,
  frameType,
  parseFont,
  parseTrajectory,
  parseColor,
  kfnColor,
  parseAnimation,
  parseIni,
  parseSongIni,
} from '../src/kfn/parseSongIni'

describe('parseIni', () => {
  it('parses sections and keeps value whitespace', () => {
    const ini = parseIni('[A]\r\nx=1\r\n; comment\r\ny= padded \r\n\r\n[B]\nz=a=b')
    expect(ini.get('A')).toEqual(
      new Map([
        ['x', '1'],
        ['y', ' padded '],
      ]),
    )
    expect(ini.get('B')?.get('z')).toBe('a=b')
  })
})

describe('kfnColor', () => {
  it('converts #RRGGBBAA and #RRGGBB', () => {
    expect(kfnColor('#1F6AB6FF', 'x')).toBe('rgb(31 106 182)')
    expect(kfnColor('#00000080', 'x')).toBe('rgb(0 0 0 / 0.502)')
    expect(kfnColor('#FFFFFF', 'x')).toBe('rgb(255 255 255)')
    expect(kfnColor('bogus', 'fallback')).toBe('fallback')
    expect(kfnColor(undefined, 'fallback')).toBe('fallback')
  })

  it('reads its colors back, for changing their transparency', () => {
    expect(parseColor(kfnColor('#F4D146E6', ''))).toEqual({ r: 244, g: 209, b: 70, alpha: 0.902 })
    expect(parseColor('#c7e55c')).toEqual({ r: 199, g: 229, b: 92, alpha: 1 })
    expect(parseColor('red')).toBeNull()
    expect(cssRgb({ r: 1, g: 2, b: 3 }, 0.5)).toBe('rgb(1 2 3 / 0.5)')
    expect(cssRgb({ r: 1, g: 2, b: 3 })).toBe('rgb(1 2 3)')
  })
})

describe('parseSongIni', () => {
  const text = songIniText({
    title: 'Song',
    artist: 'Singer',
    musicFile: 'a, b.mp3',
    backgroundImage: 'bg.jpg',
    texts: ['A/ka/i ho/p/pe', '', 'Ki/i/ro'],
    syncs: Array.from({ length: 45 }, (_, i) => 100 + i * 10),
    font: 'Verdana*24',
  })
  const song = parseSongIni(text)

  it('reads general metadata and the music source', () => {
    expect(song.title).toBe('Song')
    expect(song.artist).toBe('Singer')
    expect(song.musicFile).toBe('a, b.mp3')
    expect(song.globalShift).toBe(0)
  })

  it('reads the background effect', () => {
    expect(song.effects[0]).toMatchObject({ kind: 'background', image: 'bg.jpg', enabled: true })
  })

  it('reads lyrics, syncs across multiple Sync lines, and style', () => {
    const lyrics = song.effects[1]!
    if (lyrics.kind !== 'lyrics') throw new Error('expected lyrics')
    expect(lyrics.texts).toEqual(['A/ka/i ho/p/pe', '', 'Ki/i/ro'])
    expect(lyrics.syncs).toHaveLength(45)
    expect(lyrics.syncs[44]).toBe(540)
    expect(lyrics.style).toMatchObject({
      fontFamily: 'Verdana',
      fontSize: 24,
      alignment: 'center',
      trajectory: { name: 'PlainBottomToTop', speed: 1 },
      activeColor: 'rgb(31 106 182)',
    })
  })

  it('reads the size and the style from Font', () => {
    expect(parseFont('Arial*18')).toMatchObject({ fontSize: 18, bold: false, italic: false })
    expect(parseFont('Arial*274')).toMatchObject({ fontSize: 18, bold: true, italic: false })
    expect(parseFont('Arial*530')).toMatchObject({ fontSize: 18, bold: false, italic: true })
    expect(parseFont('Arial*788')).toMatchObject({ fontSize: 20, bold: true, italic: true })
    expect(parseFont('Arial')).toMatchObject({ fontSize: 18, bold: false, italic: false })
    expect(parseFont('Arial*512')).toMatchObject({ fontSize: 18, italic: true })
  })

  it('reads the outline thickness and shadow from FrameType', () => {
    expect(frameType('Frame3')).toEqual({ width: 3, shadow: false })
    expect(frameType('Frame2')).toEqual({ width: 2, shadow: false })
    expect(frameType('NoFrame')).toEqual({ width: 0, shadow: false })
    expect(frameType('NoBorder')).toEqual({ width: 0, shadow: false })
    expect(frameType(undefined)).toEqual({ width: DEFAULT_FRAME_WIDTH, shadow: false })
    expect(frameType('Shadow')).toEqual({ width: DEFAULT_FRAME_WIDTH, shadow: true })
  })

  it('reads the speed of a trajectory, within reason', () => {
    const speeds = [
      'PlainBottomToTop*0.707107*1.000000',
      'Still*2.828427',
      'Still',
      'Still*x',
      'Still*0',
      'Still*99',
    ]
    expect(speeds.map((v) => parseTrajectory(v).speed)).toEqual([0.707107, 2.828427, 1, 1, 1, 4])
  })

  it('reads the trajectory and whether lines fade', () => {
    const s = parseSongIni(
      '[General]\nEffectCount=2\n[Eff1]\nID=1\nTrajectory=Still*1.000000*1.0\nIsFade=0\n[Eff2]\nID=1',
    )
    const [still, plain] = s.effects
    if (still?.kind !== 'lyrics' || plain?.kind !== 'lyrics') throw new Error('expected lyrics')
    expect(still.style).toMatchObject({ trajectory: { name: 'Still' }, fade: false })
    expect(plain.style).toMatchObject({ trajectory: { name: '', speed: 1 }, fade: true })
  })

  it('reads the shadow frame, width stretch and singer caption', () => {
    const s = parseSongIni(
      '[General]\nEffectCount=2\n[Eff1]\nID=1\nFrameType=Shadow\nAspectRatio=1.5\nCaption=Dejiko\n[Eff2]\nID=1',
    )
    const [shadow, plain] = s.effects
    if (shadow?.kind !== 'lyrics' || plain?.kind !== 'lyrics') throw new Error('expected lyrics')
    expect(shadow.style).toMatchObject({ frameShadow: true, aspectRatio: 1.5 })
    expect(shadow.caption).toBe('Dejiko')
    expect(plain.style).toMatchObject({ frameShadow: false, aspectRatio: 1 })
    expect(plain.caption).toBe('')
  })

  it('treats Enabled=0 as disabled and unknown effects as other', () => {
    const s = parseSongIni('[General]\nEffectCount=1\n[Eff1]\nID=7\nEnabled=0')
    expect(s.effects).toEqual([expect.objectContaining({ kind: 'other', id: 7, enabled: false })])
    expect(s.musicFile).toBeNull()
  })
})

describe('animations', () => {
  it('parses times, several actions, and file names with commas', () => {
    expect(
      parseAnimation(
        '8381|ChgColColor:TargetColor=#FFFFFF,FadeTime=0|ChgBgImg:LibImage=Me, myself, and I.jpg,Effect=AlphaBlending,TransitionTime=19,TransType=Smooth',
      ),
    ).toEqual({
      timeCs: 8381,
      actions: [
        { type: 'ChgColColor', params: { TargetColor: '#FFFFFF', FadeTime: '0' } },
        {
          type: 'ChgBgImg',
          params: {
            LibImage: 'Me, myself, and I.jpg',
            Effect: 'AlphaBlending',
            TransitionTime: '19',
            TransType: 'Smooth',
          },
        },
      ],
    })
    expect(parseAnimation('not a number|X:y=1')).toBeNull()
  })

  it('reads NbAnim animations, base offsets and video effects', () => {
    const song = parseSongIni(
      [
        '[General]',
        'EffectCount=2',
        '[Eff1]',
        'ID=51',
        'LibImage=a.jpg',
        'OffsetX=-10',
        'Depth=-1',
        'ImageColor=#FFFFFF80',
        'NbAnim=2',
        'Anim1=300|ChgBgImg:LibImage=c.jpg,Effect=NoTransition,TransitionTime=0',
        'Anim0=100|ChgBgImg:LibImage=b.jpg,Effect=Fade,TransitionTime=20',
        '[Eff2]',
        'ID=62',
        'VideoFile=UseMusicSource',
        'LoopVideo=1',
        'SeekTime=0',
        'DisplayLastFrame=0',
      ].join('\n'),
    )
    const bg = song.effects[0]!
    expect(bg).toMatchObject({ kind: 'background', offsetX: -10, depth: -1, imageColor: '#FFFFFF80' })
    expect(bg.animations.map((a) => a.timeCs)).toEqual([100, 300])
    expect(song.effects[1]).toMatchObject({
      kind: 'video',
      videoFile: 'UseMusicSource',
      loop: true,
      seekCs: 0,
    })
  })
})
