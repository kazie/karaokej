import { describe, expect, it } from 'vitest'
import { initialState, reduce as reduceAt, type SessionAction } from '../src/shared/session'
import type { QueueItem, SessionSettings, SessionState } from '../src/shared/protocol'
import { DEFAULT_SETTINGS } from '../src/shared/settings'

const reduce = (state: SessionState, action: SessionAction, now = 0) => reduceAt(state, action, now)

function item(id: string): QueueItem {
  return {
    id,
    addedAt: 0,
    ball: true,
    song: {
      id: `song-${id}`,
      title: id,
      artist: '',
      album: '',
      category: '',
      subcategory: '',
      path: `${id}.kfn`,
    },
  }
}

function run(...actions: SessionAction[]): SessionState {
  return actions.reduce((s, action) => reduce(s, action), initialState())
}

const ids = (s: SessionState) => s.queue.map((i) => i.id)

describe('session reducer', () => {
  it('starts the first enqueued song and queues the rest', () => {
    const s = run({ type: 'enqueue', item: item('a') }, { type: 'enqueue', item: item('b') })
    expect(s.current?.id).toBe('a')
    expect(s.status).toBe('loading')
    expect(ids(s)).toEqual(['b'])
  })

  it('plays once the screen reports loaded, and only for the current item', () => {
    const s = run({ type: 'enqueue', item: item('a') }, { type: 'loaded', itemId: 'x', durationMs: 1 })
    expect(s.status).toBe('loading')
    const loaded = reduce(s, { type: 'loaded', itemId: 'a', durationMs: 5000 })
    expect(loaded).toMatchObject({ status: 'playing', durationMs: 5000 })
  })

  it('advances on ended, then goes idle', () => {
    let s = run({ type: 'enqueue', item: item('a') }, { type: 'enqueue', item: item('b') })
    s = reduce(s, { type: 'ended', itemId: 'a' })
    expect(s.current?.id).toBe('b')
    expect(s.queue).toEqual([])
    s = reduce(s, { type: 'ended', itemId: 'a' })
    expect(s.current?.id).toBe('b')
    s = reduce(s, { type: 'ended', itemId: 'b' })
    expect(s).toMatchObject({ current: null, status: 'idle' })
  })

  it('skips, pauses, resumes and restarts', () => {
    let s = run(
      { type: 'enqueue', item: item('a') },
      { type: 'enqueue', item: item('b') },
      { type: 'loaded', itemId: 'a', durationMs: 1 },
    )
    s = reduce(s, { type: 'pause' })
    expect(s.status).toBe('paused')
    expect(reduce(s, { type: 'pause' })).toBe(s)
    s = reduce(s, { type: 'resume' })
    expect(s.status).toBe('playing')
    s = reduce(reduce(s, { type: 'progress', itemId: 'a', positionMs: 900 }), { type: 'restart' })
    expect(s.request).toEqual({ seq: 1, kind: 'restart' })
    s = reduce(s, { type: 'skip' })
    expect(s).toMatchObject({ status: 'loading', current: { id: 'b' } })
  })

  it('removes, moves and plays queued items now', () => {
    let s = run(...['a', 'b', 'c', 'd'].map((id) => ({ type: 'enqueue' as const, item: item(id) })))
    s = reduce(s, { type: 'move', itemId: 'd', toIndex: 0 })
    expect(ids(s)).toEqual(['d', 'b', 'c'])
    s = reduce(s, { type: 'move', itemId: 'd', toIndex: 99 })
    expect(ids(s)).toEqual(['b', 'c', 'd'])
    s = reduce(s, { type: 'remove', itemId: 'c' })
    expect(ids(s)).toEqual(['b', 'd'])
    s = reduce(s, { type: 'playNow', itemId: 'd' })
    expect(s.current?.id).toBe('d')
    expect(ids(s)).toEqual(['b'])
    s = reduce(s, { type: 'remove', itemId: 'd' })
    expect(s.current?.id).toBe('b')
  })

  it('ignores unknown items', () => {
    const s = run({ type: 'enqueue', item: item('a') })
    expect(reduce(s, { type: 'remove', itemId: 'zz' })).toBe(s)
    expect(reduce(s, { type: 'move', itemId: 'zz', toIndex: 0 })).toBe(s)
    expect(reduce(s, { type: 'playNow', itemId: 'zz' })).toBe(s)
    expect(reduce(initialState(), { type: 'skip' })).toEqual(initialState())
  })

  it('records failures and moves on', () => {
    const s = run(
      { type: 'enqueue', item: item('a') },
      { type: 'enqueue', item: item('b') },
      { type: 'failed', itemId: 'a', message: 'bad file' },
    )
    expect(s.current?.id).toBe('b')
    expect(s.lastError).toBe('Could not play “a”: bad file')

    // There is time to read it while the next song plays.
    const playing = reduce(s, { type: 'loaded', itemId: 'b', durationMs: 1000 })
    expect(playing.lastError).toBe(s.lastError)
    expect(reduce(playing, { type: 'ended', itemId: 'b' }).lastError).toBeNull()
  })
})

describe('playback controls', () => {
  const playing = () =>
    run(
      { type: 'enqueue', item: item('a') },
      { type: 'enqueue', item: item('b') },
      { type: 'loaded', itemId: 'a', durationMs: 1 },
    )

  it('numbers seek, restart and skip requests for the screen', () => {
    let s = reduce(playing(), { type: 'seekBy', deltaMs: 10_000 })
    expect(s.request).toEqual({ seq: 1, kind: 'seekBy', deltaMs: 10_000 })
    s = reduce(s, { type: 'restart' })
    expect(s.request).toEqual({ seq: 2, kind: 'restart' })
    s = reduce(s, { type: 'seekBy', deltaMs: -1e12 })
    expect(s.request).toMatchObject({ seq: 3, deltaMs: -600_000 })
    expect(reduce(initialState(), { type: 'seekBy', deltaMs: 1 }).request).toBeNull()
  })

  it('is at the beginning as soon as Restart is asked for, also before a screen has done it', () => {
    const at = reduce(playing(), { type: 'progress', itemId: 'a', positionMs: 5000 })
    expect(reduce(at, { type: 'restart' }).positionMs).toBe(0)
  })

  it('ignores seek, restart and skip while the song is still loading', () => {
    const loading = run({ type: 'enqueue', item: item('a') })
    expect(loading.status).toBe('loading')
    expect(reduce(loading, { type: 'seekBy', deltaMs: 10_000 })).toBe(loading)
    expect(reduce(loading, { type: 'restart' })).toBe(loading)
    const skippable = reduce(loading, { type: 'progress', itemId: 'a', positionMs: 0, skippable: true })
    expect(reduce(skippable, { type: 'skipInterlude' })).toBe(skippable)
  })

  it('only skips an interlude the screen reported as skippable', () => {
    let s = playing()
    expect(reduce(s, { type: 'skipInterlude' })).toBe(s)
    s = reduce(s, { type: 'progress', itemId: 'a', positionMs: 500, skippable: true })
    expect(s.skippable).toBe(true)
    expect(reduce(s, { type: 'skipInterlude' }).request).toEqual({ seq: 1, kind: 'skipGap' })
    s = reduce(s, { type: 'progress', itemId: 'a', positionMs: 900 })
    expect(s.skippable).toBe(false)
  })

  it('snaps speed to the offered steps and resets it for the next song', () => {
    let s = reduce(playing(), { type: 'setSpeed', rate: 1.23 })
    expect(s.playbackRate).toBe(1.2)
    expect(reduce(s, { type: 'setSpeed', rate: 9 }).playbackRate).toBe(2)
    expect(reduce(s, { type: 'setSpeed', rate: 0.1 }).playbackRate).toBe(0.5)
    s = reduce(s, { type: 'skip' })
    expect(s).toMatchObject({ current: { id: 'b' }, playbackRate: 1 })
    expect(reduce(initialState(), { type: 'setSpeed', rate: 2 }).playbackRate).toBe(1)
  })

  it('toggles the ball per song', () => {
    let s = reduce(playing(), { type: 'setBall', itemId: 'a', enabled: false })
    expect(s.current?.ball).toBe(false)
    s = reduce(s, { type: 'setBall', itemId: 'b', enabled: false })
    expect(s.queue[0]?.ball).toBe(false)
    expect(reduce(s, { type: 'setBall', itemId: 'zz', enabled: true })).toBe(s)
  })

  it('changes only the settings it is given', () => {
    const s = reduce(initialState(), {
      type: 'updateSettings',
      settings: { leadInMs: 5000, outline: 'extra' },
    })
    expect(s.settings).toEqual({ ...DEFAULT_SETTINGS, leadInMs: 5000, outline: 'extra' })
    expect(reduce(s, { type: 'updateSettings', settings: { outline: 'extra' } })).toBe(s)
  })
})

describe('breaks between songs', () => {
  /** Song a is playing, b and c are queued. */
  const playing = (settings: Partial<SessionSettings> = {}) =>
    run(
      { type: 'updateSettings', settings: { breakMs: 10_000, ...settings } },
      ...['a', 'b', 'c'].map((id) => ({ type: 'enqueue' as const, item: item(id) })),
      { type: 'loaded', itemId: 'a', durationMs: 1 },
    )
  const onBreak = () => reduce(playing(), { type: 'ended', itemId: 'a' }, 1000)

  it('waits after a song, then starts the next one', () => {
    const s = onBreak()
    expect(s).toMatchObject({ status: 'break', current: null, breakEndsAt: 11_000 })
    expect(ids(s)).toEqual(['b', 'c'])
    const next = reduce(s, { type: 'breakOver' })
    expect(next).toMatchObject({ status: 'loading', current: { id: 'b' }, breakEndsAt: null })
  })

  it('can be cut short', () => {
    expect(reduce(onBreak(), { type: 'resume' })).toMatchObject({ status: 'loading', current: { id: 'b' } })
  })

  it('can be held until someone starts the next song', () => {
    const held = reduce(onBreak(), { type: 'holdBreak' })
    expect(held).toMatchObject({ status: 'break', breakEndsAt: null })
    // A timer that was already due must not end it, and a second press changes nothing.
    expect(reduce(held, { type: 'breakOver' })).toBe(held)
    expect(reduce(held, { type: 'holdBreak' })).toBe(held)
    expect(reduce(held, { type: 'resume' })).toMatchObject({ status: 'loading', current: { id: 'b' } })
  })

  it('is not held by a pause meant for the song that just ended', () => {
    const s = onBreak()
    expect(reduce(s, { type: 'pause' })).toBe(s)
  })

  it('follows a skipped or failed song, unless skipping should not pause', () => {
    expect(reduce(playing(), { type: 'skip' }).status).toBe('break')
    const direct = playing({ breakAfterSkip: false })
    expect(reduce(direct, { type: 'skip' })).toMatchObject({ status: 'loading', current: { id: 'b' } })
    expect(reduce(direct, { type: 'ended', itemId: 'a' }).status).toBe('break')
    expect(reduce(direct, { type: 'failed', itemId: 'a', message: 'x' })).toMatchObject({
      status: 'break',
      lastError: 'Could not play “a”: x',
    })
    // The reason outlasts the break, until the next song is over as well.
    const failed = reduce(playing(), { type: 'failed', itemId: 'a', message: 'x' })
    const next = reduce(failed, { type: 'breakOver' })
    expect(next).toMatchObject({ current: { id: 'b' }, lastError: 'Could not play “a”: x' })
    expect(reduce(next, { type: 'ended', itemId: 'b' }).lastError).toBeNull()
  })

  it('lets the queue change meanwhile', () => {
    let s = reduce(onBreak(), { type: 'move', itemId: 'c', toIndex: 0 })
    s = reduce(s, { type: 'enqueue', item: item('d') })
    expect(s.status).toBe('break')
    expect(ids(s)).toEqual(['c', 'b', 'd'])
    expect(reduce(s, { type: 'playNow', itemId: 'd' })).toMatchObject({
      status: 'loading',
      current: { id: 'd' },
      breakEndsAt: null,
    })
  })

  it('ends when nothing is left to wait for, and never follows the last song', () => {
    let s = onBreak()
    for (const itemId of ['b', 'c']) s = reduce(s, { type: 'remove', itemId })
    expect(s).toMatchObject({ status: 'idle', breakEndsAt: null })
    const last = reduce(reduce(onBreak(), { type: 'playNow', itemId: 'c' }), { type: 'remove', itemId: 'b' })
    expect(reduce(last, { type: 'ended', itemId: 'c' })).toMatchObject({ status: 'idle', current: null })
  })
})

describe('waiting for the song library', () => {
  const loading = () => run({ type: 'enqueue', item: item('a') }, { type: 'enqueue', item: item('b') })
  const waiting = () => reduce(loading(), { type: 'waiting', itemId: 'a' })

  it('keeps the queue as it is, and only concerns the current song', () => {
    expect(waiting()).toEqual({ ...loading(), waiting: true })
    const s = loading()
    expect(reduce(s, { type: 'waiting', itemId: 'b' })).toBe(s)
  })

  it('is over when the song is loaded, and a late report changes nothing', () => {
    const playing = reduce(waiting(), { type: 'loaded', itemId: 'a', durationMs: 1 })
    expect(playing).toMatchObject({ status: 'playing', waiting: false })
    // A second screen may still be trying.
    expect(reduce(playing, { type: 'waiting', itemId: 'a' })).toBe(playing)
  })

  it('is over when no screen is left to wait', () => {
    expect(reduce(waiting(), { type: 'screens', count: 1 })).toMatchObject({ waiting: true })
    expect(reduce(waiting(), { type: 'screens', count: 0 })).toMatchObject({ waiting: false })
  })

  it('is over when the song is skipped or removed', () => {
    for (const action of [{ type: 'skip' }, { type: 'remove', itemId: 'a' }] as const) {
      expect(reduce(waiting(), action)).toMatchObject({ current: { id: 'b' }, waiting: false })
    }
  })
})

describe('a song whose file has moved', () => {
  const movedSong = (id: string) => ({ ...item(id).song, id: `new-${id}`, path: `B/${id}.kfn` })
  const moved = (id: string): SessionAction => ({
    type: 'moved',
    songs: new Map([[`song-${id}`, movedSong(id)]]),
  })
  const kim = { ...item('a'), singer: 'Kim', ball: false }
  const playing = () =>
    run(
      { type: 'enqueue', item: kim },
      { type: 'loaded', itemId: 'a', durationMs: 9000 },
      { type: 'progress', itemId: 'a', positionMs: 1000 },
    )

  it('is followed by the current song, which goes on as it was', () => {
    const s = playing()
    expect(reduce(s, moved('a'))).toEqual({ ...s, current: { ...kim, song: movedSong('a') } })
  })

  it('is followed wherever it is queued', () => {
    const twice = [item('b'), { ...item('b'), id: 'c', singer: 'Sam' }]
    let s = playing()
    for (const queued of twice) s = reduce(s, { type: 'enqueue', item: queued })
    const after = reduce(s, moved('b'))
    expect(after.queue).toEqual(twice.map((i) => ({ ...i, song: movedSong('b') })))
    expect(after.current).toBe(s.current)
  })

  it('changes nothing in a room that does not have it', () => {
    const s = playing()
    expect(reduce(s, moved('z'))).toBe(s)
    const idle = initialState()
    expect(reduce(idle, moved('a'))).toBe(idle)
  })
})
