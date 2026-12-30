import { buildKfn, concatBytes, latin1Bytes, songIniText, type SongIniLyrics } from '../kfn/buildKfn'
import { KfnEntryType } from '../kfn/parseKfn'
import { buildTimeline, splitSyllables } from '../kfn/timeline'

/** Neutral placeholder lyrics for stories and tests. */
export const DEMO_TEXTS = [
  'This is the de/mo song',
  'Each syl/la/ble lights up in time',
  '',
  // `_` joins two words into one syllable, shown with a space.
  'Lines scroll up/ward as_they are sung',
  'The next line waits be/low',
  '',
  'Scan the code to add a song',
  'The end of the de/mo',
]

const encoder = new TextEncoder()

/** Pause (cs) after each blank line; the first one is an instrumental interlude. */
const DEMO_PAUSES: Record<number, number> = { 2: 800 }

/** Evenly paced sync marks in centiseconds. */
function demoSyncs(texts = DEMO_TEXTS, pauses = DEMO_PAUSES): number[] {
  const syncs: number[] = []
  let t = 150
  for (const [index, line] of texts.entries()) {
    const syllables = splitSyllables(line)
    if (!syllables.length) {
      t += pauses[index] ?? 100
      continue
    }
    for (const syl of syllables) {
      syncs.push(t)
      t += syl.endsWith(' ') ? 40 : 30
    }
    t += 60
  }
  return syncs
}

/** 16-bit mono WAV with a short tone at every sync mark. */
export function demoWav(syncs: number[], sampleRate = 22050): Uint8Array {
  const last = syncs[syncs.length - 1] ?? 0
  const samples = Math.ceil(((last + 200) / 100) * sampleRate)
  const buf = new ArrayBuffer(44 + samples * 2)
  const v = new DataView(buf)
  const str = (o: number, s: string) => new Uint8Array(buf).set(latin1Bytes(s), o)
  str(0, 'RIFF')
  v.setUint32(4, 36 + samples * 2, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  str(36, 'data')
  v.setUint32(40, samples * 2, true)

  const scale = [262, 294, 330, 392, 440, 523]
  const toneLength = Math.floor(sampleRate * 0.18)
  syncs.forEach((cs, i) => {
    const start = Math.floor((cs / 100) * sampleRate)
    const freq = scale[i % scale.length]!
    for (let n = 0; n < toneLength && start + n < samples; n++) {
      const envelope = Math.exp((-6 * n) / toneLength)
      const sample = Math.sin((2 * Math.PI * freq * n) / sampleRate) * envelope * 0.25
      v.setInt16(44 + (start + n) * 2, sample * 0x7fff, true)
    }
  })
  return new Uint8Array(buf)
}

const svg = (
  from: string,
  to: string,
  circle: string,
) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
<rect width="400" height="300" fill="url(#g)"/>
<circle ${circle} fill="#f9f8f4" opacity="0.15"/>
</svg>`

/** Three backgrounds the demo switches between (crossfade, then an instant cut). */
const DEMO_BACKGROUNDS = {
  'demo.svg': svg('#1b2a4a', '#6a2c70', 'cx="320" cy="70" r="40"'),
  'demo2.svg': svg('#0f3b3a', '#2c6a4a', 'cx="80" cy="220" r="60"'),
  'demo3.svg': svg('#4a1b1b', '#70502c', 'cx="200" cy="150" r="90"'),
}

/** The music file name has an "Ö" and is written in windows-1252 in Song.ini, like some real files. */
export const DEMO_MUSIC_FILE = 'Demo Ö.wav'

/** Encode Song.ini as UTF-8, except the `Source=` line, which uses windows-1252. */
function mixedEncoding(ini: string): Uint8Array {
  return concatBytes(
    ini.split('\n').map((line, i, all) => {
      const text = i < all.length - 1 ? `${line}\n` : line
      return line.startsWith('Source=') ? latin1Bytes(text) : encoder.encode(text)
    }),
  )
}

const DEMO_COLORS = { inactiveColor: '#F9F8F4FF', frameColor: '#010101FF' }

/** A complete synthetic KFN file for stories and manual testing. */
export function makeDemoKfn(options: { encrypted?: boolean } = {}): Uint8Array {
  const syncs = demoSyncs()
  // Line start times in cs, for timing the demo's effects.
  const lineStartCs = (i: number) => buildTimeline({ texts: DEMO_TEXTS, syncs }).lines[i]!.start / 10
  const verse2 = lineStartCs(3)
  const verse3 = lineStartCs(6)
  const lastLine = lineStartCs(7)
  const ini = songIniText({
    title: 'Demo Song',
    artist: 'Karaokej',
    album: 'Demo',
    musicFile: DEMO_MUSIC_FILE,
    backgroundImage: 'demo.svg',
    texts: DEMO_TEXTS,
    syncs,
    activeColor: '#C7E55CFF',
    ...DEMO_COLORS,
    inactiveFrameColor: '#1E4D42FF',
    backgroundAnims: [
      `${verse2 - 150}|ChgBgImg:LibImage=demo2.svg,Effect=AlphaBlending,TransitionTime=1.5,TransType=Smooth`,
      `${verse3}|ChgBgImg:LibImage=demo3.svg,Effect=NoTransition,TransitionTime=0,TransType=Linear`,
      `${verse3}|ChgFloatDepth:TargetFloat=-2,TransTime=0.1,TransType=Linear`,
      `${verse3 + 40}|ChgFloatDepth:TargetFloat=0,TransTime=0.3,TransType=Smooth`,
      `${lastLine}|ChgBgImg:LibImage=demo.svg,Effect=MoveLeft,TransitionTime=1,TransType=Smooth`,
    ],
    lyricsAnims: [
      `${verse2}|ChgColActiveColor:TargetColor=#FFB347FF,FadeTime=1`,
      `${lastLine}|ChgSelTextEffect:Trajectory=JumpOneTime*1.000000*1.000000*1.000000*1.000000`,
    ],
  })
  return packDemo('Demo Song', ini, syncs, options.encrypted)
}

/** Build a demo KFN around `ini`: a tone at every sync mark, plus the demo backgrounds. */
function packDemo(title: string, ini: string, syncs: number[], encrypted = false): Uint8Array {
  return buildKfn({
    header: { TITL: title, ARTS: 'Karaokej', SORC: `1,I,${DEMO_MUSIC_FILE}` },
    key: encrypted ? encoder.encode('0123456789abcdef') : undefined,
    entries: [
      { name: DEMO_MUSIC_FILE, type: KfnEntryType.Music, data: demoWav(syncs) },
      ...Object.entries(DEMO_BACKGROUNDS).map(([name, content]) => ({
        name,
        type: KfnEntryType.Image,
        data: encoder.encode(content),
      })),
      { name: 'Song.ini', type: KfnEntryType.SongIni, data: mixedEncoding(ini), encrypt: encrypted },
    ],
  })
}

/** Lines (text, start in cs) paced like {@link demoSyncs}, as Song.ini texts and sync marks. */
function pacedLines(lines: readonly (readonly [number, string])[]): { texts: string[]; syncs: number[] } {
  const syncs = lines.flatMap(([start, text]) => {
    let t = start
    return splitSyllables(text).map((syl) => {
      const at = t
      t += syl.endsWith(' ') ? 40 : 30
      return at
    })
  })
  return { texts: lines.map(([, text]) => text), syncs }
}

/**
 * Two singers, each with a lyrics track: a 6 s intro, a verse each (one
 * waits while the other sings), then the last line together.
 */
export const DUET_LINES = {
  first: [
    [600, 'Sing/er one sings the first verse'],
    [950, 'The oth/er band stays emp/ty'],
    [2300, 'Both of us to/geth/er now'],
  ],
  second: [
    [1350, 'Now sing/er two takes a turn'],
    [1700, 'Their lines came up just in time'],
    [2300, 'Both of us to/geth/er now'],
  ],
} as const

/** A synthetic duet KFN, for trying out how lyrics come and go per singer. */
export function makeDuetDemoKfn(): Uint8Array {
  return packTracks('Duet Demo', 'demo2.svg', [
    {
      ...pacedLines(DUET_LINES.first),
      ...DEMO_COLORS,
      caption: 'Singer one',
      activeColor: '#C7E55CFF',
      inactiveFrameColor: '#1E4D42FF',
    },
    {
      ...pacedLines(DUET_LINES.second),
      ...DEMO_COLORS,
      caption: 'Singer two',
      activeColor: '#FF8FB1FF',
      inactiveFrameColor: '#5A1E3AFF',
    },
  ])
}

/** A demo KFN with a lyrics track per singer, on one background; a tone at every singer's sync marks. */
function packTracks(title: string, backgroundImage: string, tracks: SongIniLyrics[]): Uint8Array {
  const [first, ...rest] = tracks
  const ini = songIniText({
    title,
    artist: 'Karaokej',
    album: 'Demo',
    musicFile: DEMO_MUSIC_FILE,
    backgroundImage,
    ...first!,
    moreLyrics: rest,
  })
  const syncs = [...new Set(tracks.flatMap((t) => t.syncs))].sort((a, b) => a - b)
  return packDemo(title, ini, syncs)
}

/** A synthetic KFN whose words fly as they are sung: those of one singer at the side, and those of one whose lines circle. */
export function makeFlyingDemoKfn(): Uint8Array {
  return packTracks('Flying Demo', 'demo.svg', [
    {
      ...pacedLines([
        [150, 'These words zoom past'],
        [450, 'and so do these'],
      ]),
      ...DEMO_COLORS,
      activeColor: '#C7E55CFF',
      alignment: 'Left',
      offsetX: -20,
      offsetY: -6,
      aspectRatio: 1.4,
      selTextEffect: 'ZoomIn',
    },
    {
      ...pacedLines([[250, 'This line runs in cir/cles']]),
      ...DEMO_COLORS,
      activeColor: '#FF8FB1FF',
      trajectory: 'CrazyCircles',
      selTextEffect: 'JumpOneTime',
    },
  ])
}

const TOGETHER = [2300, 'All of us to/geth/er now'] as const

/**
 * Five named singers, one track each, like group songs with a track per
 * character: they take turns, two share a line, then all sing the last line.
 */
export const GROUP_SINGERS = [
  { caption: 'Akira', color: '#FF6B6BFF', lines: [[300, 'I start the cy/pher off'], TOGETHER] },
  { caption: 'Bea', color: '#4ECDC4FF', lines: [[700, 'Then I take the mic'], TOGETHER] },
  {
    caption: 'Chen',
    color: '#FFD93DFF',
    lines: [[1100, 'Pass it on to me'], [1500, 'We share this line'], TOGETHER],
  },
  { caption: 'Dana', color: '#A29BFEFF', lines: [[1500, 'We share this line'], TOGETHER] },
  { caption: 'Eli', color: '#FF9FF3FF', lines: [[1900, 'Last one be/fore the end'], TOGETHER] },
] as const

/** A synthetic group KFN with a lyrics track per singer, for trying out how bands come and go. */
export function makeGroupDemoKfn(): Uint8Array {
  return packTracks(
    'Group Demo',
    'demo3.svg',
    GROUP_SINGERS.map((s) => ({
      ...pacedLines(s.lines),
      caption: s.caption,
      activeColor: s.color,
      ...DEMO_COLORS,
      inactiveFrameColor: '#2A2A2AFF',
    })),
  )
}
