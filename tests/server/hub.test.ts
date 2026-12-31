import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseCommand, SessionHub, type SessionHubOptions } from '../../server/hub'
import { SongRepository } from '../../server/songs'
import type { ServerMessage, SessionState } from '../../src/shared/protocol'
import { dbWithSongs } from './helpers'

function setup(options: SessionHubOptions = {}) {
  const db = dbWithSongs()
  let n = 0
  const hub = new SessionHub(new SongRepository(db), {
    newId: () => `item${++n}`,
    now: () => 42,
    ...options,
  })
  const client = () => {
    const inbox: ServerMessage[] = []
    const c = hub.connect((json) => inbox.push(JSON.parse(json) as ServerMessage))
    return { c, inbox, last: () => inbox.at(-1)! }
  }
  return { db, hub, client }
}

let ctx: ReturnType<typeof setup>
beforeEach(() => {
  ctx = setup()
})

describe('parseCommand', () => {
  it('validates messages', () => {
    expect(parseCommand('{"type":"move","itemId":"a","toIndex":2}')).toEqual({
      type: 'move',
      itemId: 'a',
      toIndex: 2,
    })
    expect(() => parseCommand('nope')).toThrow(/JSON/)
    expect(() => parseCommand('{"type":"remove"}')).toThrow(/itemId/)
    expect(() => parseCommand('{"type":"move","itemId":"a","toIndex":"x"}')).toThrow(/toIndex/)
    expect(() => parseCommand('{"type":"hello","role":"admin"}')).toThrow(/role/)
    expect(() => parseCommand('{"type":"rm -rf"}')).toThrow(/Unknown/)
    expect(() => parseCommand('null')).toThrow(/Invalid message/)
    expect(parseCommand('{"type":"setSpeed","rate":1.5}')).toEqual({ type: 'setSpeed', rate: 1.5 })
    expect(() => parseCommand('{"type":"setSpeed","rate":"fast"}')).toThrow(/rate/)
    expect(() => parseCommand('{"type":"seekBy","deltaMs":null}')).toThrow(/deltaMs/)
    expect(() => parseCommand('{"type":"setBall","itemId":"a","enabled":"yes"}')).toThrow(/enabled/)
    expect(parseCommand('{"type":"updateSettings","settings":{"leadInMs":2000,"outline":"thick"}}')).toEqual({
      type: 'updateSettings',
      settings: { leadInMs: 2000, outline: 'thick' },
    })
    for (const settings of [
      '{"outline":"huge"}',
      '{"breakMs":-1}',
      '{"breakMs":3600001}',
      '{"breakMs":"5"}',
      '{"nope":1}',
      'null',
      '{"toString":1}',
    ]) {
      expect(() => parseCommand(`{"type":"updateSettings","settings":${settings}}`)).toThrow(/Invalid/)
    }
    expect(parseCommand('{"type":"skipInterlude"}')).toEqual({ type: 'skipInterlude' })
    expect(parseCommand('{"type":"enqueue","songId":"s","ball":false}')).toMatchObject({ ball: false })
    const progress = parseCommand('{"type":"progress","itemId":"a","positionMs":1}')
    expect(progress.type === 'progress' && progress.skippable).toBeUndefined()
  })
})

describe('SessionHub', () => {
  it('lets only screens say that they wait for the library, and does not save that', () => {
    const onSave = vi.fn()
    const { hub, client } = setup({ onSave })
    const screen = client()
    const remote = client()
    hub.handle(screen.c, '{"type":"hello","role":"screen"}')
    hub.handle(remote.c, '{"type":"enqueue","songId":"s1"}')
    onSave.mockClear()
    const report = '{"type":"waiting","itemId":"item1"}'
    hub.handle(remote.c, report)
    expect(remote.last()).toMatchObject({ type: 'error', message: 'Only screens may send waiting' })
    hub.handle(screen.c, report)
    expect(remote.last()).toMatchObject({ type: 'state', state: { waiting: true } })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('sends the current state on connect and broadcasts changes', () => {
    const a = ctx.client()
    const b = ctx.client()
    expect(a.last()).toMatchObject({ type: 'state', state: { status: 'idle' } })
    ctx.hub.handle(a.c, JSON.stringify({ type: 'enqueue', songId: 's1', singer: '  Kim  ' }))
    for (const x of [a, b]) {
      expect(x.last()).toMatchObject({
        type: 'state',
        state: {
          status: 'loading',
          current: { id: 'item1', singer: 'Kim', addedAt: 42, song: { title: 'One', path: 'A/one.kfn' } },
        },
      })
    }
  })

  it('rejects unknown songs and bad input with an error to the sender only', () => {
    const a = ctx.client()
    const b = ctx.client()
    ctx.hub.handle(a.c, JSON.stringify({ type: 'enqueue', songId: 'missing' }))
    expect(a.last()).toEqual({ type: 'error', message: 'Song not found' })
    ctx.hub.handle(a.c, '{')
    expect(a.last()).toEqual({ type: 'error', message: 'Invalid JSON' })
    expect(b.inbox).toHaveLength(1)
  })

  it('does not queue a song whose file is missing', () => {
    const { db, hub, client } = setup()
    db.exec("UPDATE songs SET missing_since = 1 WHERE id = 's2'")
    const a = client()
    hub.handle(a.c, JSON.stringify({ type: 'enqueue', songId: 's2' }))
    expect(a.last()).toEqual({ type: 'error', message: 'The file of that song is missing' })
    expect(hub.state).toMatchObject({ current: null, queue: [] })
  })

  it('counts screens and only lets screens report playback', () => {
    const remote = ctx.client()
    const screen = ctx.client()
    ctx.hub.handle(remote.c, JSON.stringify({ type: 'enqueue', songId: 's1' }))
    ctx.hub.handle(remote.c, JSON.stringify({ type: 'ended', itemId: 'item1' }))
    expect(remote.last()).toMatchObject({ type: 'error', message: 'Only screens may send ended' })

    ctx.hub.handle(screen.c, JSON.stringify({ type: 'hello', role: 'screen' }))
    expect(ctx.hub.state.screens).toBe(1)
    ctx.hub.handle(screen.c, JSON.stringify({ type: 'loaded', itemId: 'item1', durationMs: 1000 }))
    expect(ctx.hub.state.status).toBe('playing')
    ctx.hub.handle(screen.c, JSON.stringify({ type: 'ended', itemId: 'item1' }))
    expect(ctx.hub.state.status).toBe('idle')

    ctx.hub.disconnect(screen.c)
    expect(ctx.hub.state.screens).toBe(0)
    expect(remote.last()).toMatchObject({ state: { screens: 0 } })
  })

  it('answers ping with pong to the sender only', () => {
    const a = ctx.client()
    const b = ctx.client()
    ctx.hub.handle(a.c, JSON.stringify({ type: 'ping' }))
    expect(a.last()).toEqual({ type: 'pong' })
    expect(b.inbox).toHaveLength(1)
  })

  it('plays songs of unknown length (duration 0) and rejects a missing duration', () => {
    const remote = ctx.client()
    const screen = ctx.client()
    ctx.hub.handle(screen.c, JSON.stringify({ type: 'hello', role: 'screen' }))
    ctx.hub.handle(remote.c, JSON.stringify({ type: 'enqueue', songId: 's1' }))
    // Infinity serializes as null, which must not be accepted as a length.
    ctx.hub.handle(screen.c, JSON.stringify({ type: 'loaded', itemId: 'item1', durationMs: Infinity }))
    expect(screen.last()).toEqual({ type: 'error', message: 'Invalid durationMs' })
    ctx.hub.handle(screen.c, JSON.stringify({ type: 'loaded', itemId: 'item1', durationMs: 0 }))
    expect(ctx.hub.state).toMatchObject({ status: 'playing', durationMs: 0 })
    ctx.hub.handle(remote.c, JSON.stringify({ type: 'pause' }))
    expect(ctx.hub.state.status).toBe('paused')
  })

  it('passes the skippable report from the screen through to the session', () => {
    const remote = ctx.client()
    const screen = ctx.client()
    ctx.hub.handle(screen.c, JSON.stringify({ type: 'hello', role: 'screen' }))
    ctx.hub.handle(remote.c, JSON.stringify({ type: 'enqueue', songId: 's1' }))
    ctx.hub.handle(screen.c, JSON.stringify({ type: 'loaded', itemId: 'item1', durationMs: 60_000 }))
    ctx.hub.handle(
      screen.c,
      JSON.stringify({ type: 'progress', itemId: 'item1', positionMs: 0, skippable: true }),
    )
    expect(ctx.hub.state.skippable).toBe(true)
    ctx.hub.handle(remote.c, JSON.stringify({ type: 'skipInterlude' }))
    expect(ctx.hub.state.request).toEqual({ seq: 1, kind: 'skipGap' })
    ctx.hub.handle(
      screen.c,
      JSON.stringify({ type: 'progress', itemId: 'item1', positionMs: 1, skippable: 'x' }),
    )
    expect(screen.last()).toEqual({ type: 'error', message: 'Invalid skippable' })
  })

  it('queues songs with the ball on unless the singer turned it off', () => {
    const a = ctx.client()
    ctx.hub.handle(a.c, JSON.stringify({ type: 'enqueue', songId: 's1' }))
    ctx.hub.handle(a.c, JSON.stringify({ type: 'enqueue', songId: 's2', ball: false }))
    expect(ctx.hub.state.current?.ball).toBe(true)
    expect(ctx.hub.state.queue[0]?.ball).toBe(false)
  })

  it('does not broadcast when nothing changed', () => {
    const a = ctx.client()
    ctx.hub.handle(a.c, JSON.stringify({ type: 'pause' }))
    expect(a.inbox).toHaveLength(1)
  })

  it('starts the next song by itself when a break is over, but not while it is on hold', () => {
    vi.useFakeTimers()
    try {
      const { hub, client } = setup({ now: Date.now })
      const screen = client()
      const send = (command: object) => hub.handle(screen.c, JSON.stringify(command))
      send({ type: 'hello', role: 'screen' })
      send({ type: 'updateSettings', settings: { breakMs: 10_000 } })
      for (const songId of ['s1', 's2', 's1']) send({ type: 'enqueue', songId })

      send({ type: 'ended', itemId: 'item1' })
      vi.advanceTimersByTime(9_999)
      expect(hub.state.status).toBe('break')
      vi.advanceTimersByTime(1)
      expect(screen.last()).toMatchObject({ state: { status: 'loading', current: { id: 'item2' } } })

      send({ type: 'ended', itemId: 'item2' })
      send({ type: 'holdBreak' })
      vi.advanceTimersByTime(60 * 60_000)
      expect(hub.state.status).toBe('break')
      send({ type: 'resume' })
      expect(hub.state.current?.id).toBe('item3')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('SessionHub, counting plays', () => {
  /** A hub with a screen, which notes the songs that are reported as played. */
  function party(state?: SessionState) {
    const played: string[] = []
    const { hub, client } = setup({ state, onPlayed: (songId) => played.push(songId) })
    const screen = () => {
      const { c } = client()
      const send = (command: object) => hub.handle(c, JSON.stringify(command))
      send({ type: 'hello', role: 'screen' })
      return send
    }
    const send = screen()
    const enqueue = (...songIds: string[]) => {
      for (const songId of songIds) send({ type: 'enqueue', songId })
    }
    const loaded = (itemId: string, durationMs = 60_000) => send({ type: 'loaded', itemId, durationMs })
    const progress = (itemId: string, positionMs: number) => send({ type: 'progress', itemId, positionMs })
    const ended = (itemId: string) => send({ type: 'ended', itemId })
    return { hub, played, screen, send, enqueue, loaded, progress, ended }
  }

  it('counts a song once, when it reaches half its length', () => {
    const { played, enqueue, loaded, progress, ended } = party()
    enqueue('s1')
    loaded('item1')
    progress('item1', 29_999)
    expect(played).toEqual([])
    progress('item1', 30_000)
    expect(played).toEqual(['s1'])
    progress('item1', 45_000)
    ended('item1')
    expect(played).toEqual(['s1'])
  })

  it('counts a song that ends without having reported its second half', () => {
    const { played, enqueue, loaded, ended } = party()
    enqueue('s1')
    loaded('item1')
    ended('item1')
    expect(played).toEqual(['s1'])
  })

  it.each([
    { what: 'a skip', command: { type: 'skip' } },
    { what: 'its removal', command: { type: 'remove', itemId: 'item1' } },
    { what: 'another song being played', command: { type: 'playNow', itemId: 'item2' } },
  ])('counts a song left by $what only if it was past the middle', ({ command }) => {
    for (const { positionMs, counted } of [
      { positionMs: 10_000, counted: [] },
      { positionMs: 40_000, counted: ['s1'] },
    ]) {
      const { played, send, enqueue, loaded, progress } = party()
      enqueue('s1', 's2')
      loaded('item1')
      progress('item1', positionMs)
      send(command)
      expect(played).toEqual(counted)
    }
  })

  it('does not count a song again when it is restarted', () => {
    const { played, send, enqueue, loaded, progress, ended } = party()
    enqueue('s1')
    loaded('item1')
    progress('item1', 40_000)
    send({ type: 'restart' })
    progress('item1', 0)
    progress('item1', 40_000)
    ended('item1')
    expect(played).toEqual(['s1'])
  })

  it('counts a song once in a room with two screens', () => {
    const { played, screen, enqueue, loaded, progress, ended } = party()
    const second = screen()
    enqueue('s1', 's2')
    loaded('item1')
    progress('item1', 40_000)
    second({ type: 'progress', itemId: 'item1', positionMs: 39_000 })
    ended('item1')
    second({ type: 'ended', itemId: 'item1' })
    expect(played).toEqual(['s1'])
  })

  it('counts a song of unknown length when it ends, and not before', () => {
    const { played, send, enqueue, loaded, progress, ended } = party()
    enqueue('s1', 's2')
    loaded('item1', 0)
    progress('item1', 600_000)
    expect(played).toEqual([])
    ended('item1')
    expect(played).toEqual(['s1'])
    loaded('item2', 0)
    progress('item2', 600_000)
    send({ type: 'skip' })
    expect(played).toEqual(['s1'])
  })

  it('does not count a song that fails before the middle', () => {
    const { played, send, enqueue, loaded, progress } = party()
    enqueue('s1', 's2')
    loaded('item1')
    progress('item1', 10_000)
    send({ type: 'failed', itemId: 'item1', message: 'broken' })
    send({ type: 'failed', itemId: 'item2', message: 'broken' })
    expect(played).toEqual([])
  })

  it('counts each turn of a song that is queued twice', () => {
    const { played, enqueue, loaded, progress, ended } = party()
    enqueue('s1', 's1')
    for (const item of ['item1', 'item2']) {
      loaded(item)
      progress(item, 40_000)
      ended(item)
    }
    expect(played).toEqual(['s1', 's1'])
  })

  /** The session as a restart may find it: song s1, 60 s long, at `positionMs`. */
  function savedAt(positionMs: number): SessionState {
    const before = party()
    before.enqueue('s1')
    before.loaded('item1')
    before.progress('item1', positionMs)
    return before.hub.state
  }

  it('takes a restored song past the middle as counted', () => {
    const { played, progress, ended } = party(savedAt(30_000))
    progress('item1', 40_000)
    ended('item1')
    expect(played).toEqual([])
  })

  it('counts a restored song that had not reached the middle', () => {
    const { played, progress } = party(savedAt(29_999))
    expect(played).toEqual([])
    progress('item1', 30_000)
    expect(played).toEqual(['s1'])
  })
})
