import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { songId } from '../../server/indexer'
import { parseKfn } from '../../src/kfn/parseKfn'
import type { CategoryCount, NewRoom, ServerInfo, SessionState, SongPage } from '../../src/shared/protocol'
import { isRoomCode, MAIN_ROOM, ROOM_HEADER } from '../../src/shared/rooms'
import { DEFAULT_SETTINGS } from '../../src/shared/settings'
import { createTestApp, isRoot, joinRoom, kfnBytes, tempLibrary, withMode } from './helpers'

const lib = tempLibrary()
const staticDir = mkdtempSync(join(tmpdir(), 'karaokej-static-'))
let app: Awaited<ReturnType<typeof createTestApp>>['app']

beforeAll(async () => {
  lib.write('Anime/We Are.kfn', kfnBytes('We Are!', 'Kitadani Hiroshi'))
  lib.write('Jul/Snow.kfn', kfnBytes('Snow'))
  lib.write('Jul/Tomte/Bells.kfn', kfnBytes('Bells'))
  writeFileSync(join(staticDir, 'index.html'), '<title>Karaokej</title>')
  mkdirSync(join(staticDir, 'assets'))
  writeFileSync(join(staticDir, 'assets', 'index-abc.js'), '')
  ;({ app } = await createTestApp(lib.root, {
    publicUrl: 'http://karaoke.local',
    staticDir,
  }))
})

afterAll(() => {
  lib.cleanup()
  rmSync(staticDir, { recursive: true, force: true })
})

const get = (path: string) => app.request(path)
const json = { 'Content-Type': 'application/json' }

describe('REST API', () => {
  it('reports health and info', async () => {
    const health = await get('/api/health')
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ ok: true, db: true, libraryReachable: true })

    expect((await (await get('/api/info')).json()) as ServerInfo).toEqual({
      publicUrl: 'http://karaoke.local',
      needsPassword: false,
    })
  })

  it('searches songs and lists categories', async () => {
    const page = (await (await get('/api/songs?q=kitadani')).json()) as SongPage
    expect(page.total).toBe(1)
    expect(page.songs[0]).toMatchObject({ title: 'We Are!', category: 'Anime', path: 'Anime/We Are.kfn' })
    const byCategory = (await (await get('/api/songs?category=Jul')).json()) as SongPage
    expect(byCategory.songs.map((s) => s.title).sort()).toEqual(['Bells', 'Snow'])
    const bySubfolder = (await (await get('/api/songs?category=Jul&subcategory=Tomte')).json()) as SongPage
    expect(bySubfolder.songs).toMatchObject([{ title: 'Bells', subcategory: 'Tomte' }])
    const direct = (await (await get('/api/songs?category=Jul&subcategory=')).json()) as SongPage
    expect(direct.songs.map((s) => s.title)).toEqual(['Snow'])
    const rootOnly = (await (await get('/api/songs?category=')).json()) as SongPage
    expect(rootOnly.total).toBe(0)
    expect((await (await get('/api/categories')).json()) as CategoryCount[]).toEqual([
      { category: 'Anime', count: 1, subcategories: [] },
      {
        category: 'Jul',
        count: 2,
        subcategories: [
          { subcategory: '', count: 1 },
          { subcategory: 'Tomte', count: 1 },
        ],
      },
    ])
  })

  it('streams a song file', async () => {
    const id = songId('Anime/We Are.kfn')
    const res = await get(`/api/songs/${id}/file`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/octet-stream')
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect(res.headers.get('content-length')).toBe(String(bytes.length))
    expect(parseKfn(bytes).meta.title).toBe('We Are!')
  })

  it('404s unknown songs and API paths', async () => {
    expect((await get('/api/songs/nope/file')).status).toBe(404)
    expect((await get('/api/songs/..%2F..%2Fetc%2Fpasswd/file')).status).toBe(404)
    expect((await get('/api/whatever')).status).toBe(404)
  })

  it('410s a song whose file disappeared', async () => {
    const id = songId('Jul/Snow.kfn')
    lib.remove('Jul/Snow.kfn')
    expect((await get(`/api/songs/${id}/file`)).status).toBe(410)
  })

  describe('the copy that a browser keeps of a song file', () => {
    const before = new Date('2024-01-01T00:00:00Z')
    const after = new Date('2025-01-01T00:00:00Z')
    let own: ReturnType<typeof tempLibrary>
    let other: typeof app
    const write = (title: string, time: Date) => {
      own.write('Song.kfn', kfnBytes(title))
      own.touch('Song.kfn', time)
    }
    beforeEach(async () => {
      own = tempLibrary()
      write('Old', before)
      ;({ app: other } = await createTestApp(own.root))
    })
    afterEach(() => own.cleanup())

    /** Ask for the song as a browser does that has a copy with this tag. */
    const ask = async (tag?: string) =>
      other.request(`/api/songs/${songId('Song.kfn')}/file`, {
        headers: tag === undefined ? {} : { 'If-None-Match': tag },
      })
    const title = async (res: Response) => parseKfn(new Uint8Array(await res.arrayBuffer())).meta.title

    it('has to be checked with the server before it is used', async () => {
      const res = await ask()
      expect(res.headers.get('cache-control')).toBe('private, no-cache')
      expect(res.headers.get('etag')).toMatch(/^"[^"]+"$/)
    })

    it('is good while the file is the same', async () => {
      const tag = (await ask()).headers.get('etag')!
      // A proxy that compresses marks the tag as weak, and a browser may name several.
      for (const sent of [tag, `W/${tag}`, `"other", ${tag}`]) {
        const res = await ask(sent)
        expect(res.status).toBe(304)
        expect(res.headers.get('etag')).toBe(tag)
        expect((await res.arrayBuffer()).byteLength).toBe(0)
      }
    })

    it.each([
      ['another time', 'New', after],
      ['another size', 'Longer', before],
      // As after `cp -p`, which keeps the time of the file that it copies.
      ['new contents of the same size and time', 'New', before],
    ])('is replaced when the file has %s, also without a scan', async (_, newTitle, time) => {
      const tag = (await ask()).headers.get('etag')!
      write(newTitle, time)
      const res = await ask(tag)
      expect(res.status).toBe(200)
      expect(res.headers.get('etag')).not.toBe(tag)
      expect(await title(res)).toBe(newTitle)
    })

    it('is not good any more once the file is gone', async () => {
      own.write('Other.kfn', kfnBytes('Other'))
      const tag = (await ask()).headers.get('etag')!
      own.remove('Song.kfn')
      expect((await ask(tag)).status).toBe(410)
    })
  })

  describe('when the library cannot be read', () => {
    let own: ReturnType<typeof tempLibrary>
    let other: typeof app
    beforeEach(async () => {
      own = tempLibrary()
      own.write('A/Song.kfn', kfnBytes('Song'))
      own.write('B/Other.kfn', kfnBytes('Other'))
      ;({ app: other } = await createTestApp(own.root))
    })
    afterEach(() => own.cleanup())

    const status = async () => (await other.request(`/api/songs/${songId('A/Song.kfn')}/file`)).status

    /** Ask for the song while `path` has these permissions. */
    const statusWith = (path: string, mode: number) => withMode(join(own.root, path), mode, status)

    it('says to wait when the folder has emptied, as when a share is unmounted', async () => {
      rmSync(join(own.root, 'A'), { recursive: true })
      rmSync(join(own.root, 'B'), { recursive: true })
      expect(await status()).toBe(503)
    })

    it('says to wait when the library folder is not there at all', async () => {
      rmSync(own.root, { recursive: true })
      expect(await status()).toBe(503)
    })

    it.skipIf(isRoot)('says to wait when a file is gone and the folder cannot be listed', async () => {
      own.remove('A/Song.kfn')
      expect(await statusWith('.', 0o333)).toBe(503)
      expect(await status()).toBe(410)
    })

    it.skipIf(isRoot)('says to wait when the file cannot be looked at', async () => {
      expect(await statusWith('A', 0o000)).toBe(503)
      expect(await statusWith('.', 0o000)).toBe(503)
      expect(await status()).toBe(200)
    })

    it.skipIf(isRoot)('fails for one file that cannot be opened', async () => {
      expect(await statusWith('A/Song.kfn', 0o000)).toBe(500)
      expect(await status()).toBe(200)
    })
  })

  it('serves a queued song by the id in the queue after its file has moved', async () => {
    const own = tempLibrary()
    try {
      own.write('A/Song.kfn', kfnBytes('Song'))
      const { app: other, indexer, rooms } = await createTestApp(own.root)
      const room = joinRoom(rooms, MAIN_ROOM)
      room.send({ type: 'enqueue', songId: songId('A/Song.kfn') })
      own.move('A/Song.kfn', 'B/Song.kfn')
      await indexer.scan()
      const res = await other.request(`/api/songs/${room.state().current!.song.id}/file`)
      expect(res.status).toBe(200)
    } finally {
      own.cleanup()
    }
  })

  it('lists a song whose file is gone as missing', async () => {
    const own = tempLibrary()
    try {
      own.write('gone.kfn', kfnBytes('Gone'))
      own.write('here.kfn', kfnBytes('Here'))
      const { app: other, indexer } = await createTestApp(own.root)
      own.remove('gone.kfn')
      await indexer.scan()
      const page = (await (await other.request('/api/songs')).json()) as SongPage
      expect(page.songs.map((s) => [s.title, s.missing])).toEqual([
        ['Gone', true],
        ['Here', undefined],
      ])
    } finally {
      own.cleanup()
    }
  })

  it('reports the library as unavailable when its folder empties while songs are indexed', async () => {
    const empty = tempLibrary()
    try {
      const { app: other } = await createTestApp(empty.root)
      expect((await other.request('/api/health')).status).toBe(200) // new, empty library is fine
      empty.write('A/Song.kfn', kfnBytes('Song'))
      const { app: mounted, indexer } = await createTestApp(empty.root)
      expect((await mounted.request('/api/health')).status).toBe(200)
      empty.remove('A/Song.kfn')
      rmSync(join(empty.root, 'A'), { recursive: true })
      const res = await mounted.request('/api/health')
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ ok: false, db: true, libraryReachable: false })
      expect(indexer.status.songCount).toBe(1)
    } finally {
      empty.cleanup()
    }
  })

  it('cannot be asked to rescan the library', async () => {
    expect((await app.request('/api/library/rescan', { method: 'POST' })).status).toBe(404)
  })

  it('starts a room with the given settings, ignoring invalid ones', async () => {
    const { app: other, rooms } = await createTestApp(lib.root)
    const settingsAfter = async (body?: string) => {
      const res = await other.request('/api/rooms', { method: 'POST', body, headers: json })
      expect(res.status).toBe(201)
      const messages: string[] = []
      rooms.join(((await res.json()) as NewRoom).room, (json) => messages.push(json))
      return (JSON.parse(messages[0]!) as { state: SessionState }).state.settings
    }
    expect(await settingsAfter('{"settings":{"breakMs":42000,"outline":"huge"}}')).toEqual({
      ...DEFAULT_SETTINGS,
      breakMs: 42_000,
    })
    for (const body of [undefined, 'not json', 'null', '{}']) {
      expect(await settingsAfter(body)).toEqual(DEFAULT_SETTINGS)
    }
    const huge = await other.request('/api/rooms', {
      method: 'POST',
      body: 'x'.repeat(20_000),
      headers: json,
    })
    expect(huge.status).toBe(413)
  })

  it('does not let other websites create rooms through a visitor', async () => {
    const res = await app.request('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{}',
    })
    expect(res.status).toBe(415)
  })

  it('creates a different room each time', async () => {
    const create = async () => {
      const res = await app.request('/api/rooms', { method: 'POST', headers: json })
      expect(res.status).toBe(201)
      return ((await res.json()) as NewRoom).room
    }
    const [a, b] = [await create(), await create()]
    expect(isRoomCode(a)).toBe(true)
    expect(a).not.toBe(b)
  })

  describe('with a site password', () => {
    let locked: Awaited<ReturnType<typeof createTestApp>>
    beforeAll(async () => {
      locked = await createTestApp(lib.root, { password: 'sing along' })
    })
    const request = (path: string, init?: RequestInit) => locked.app.request(path, init)
    const login = (password: unknown) =>
      request('/api/login', { method: 'POST', body: JSON.stringify({ password }) })
    const library = ['/api/songs', `/api/songs/${songId('Anime/We Are.kfn')}/file`, '/api/categories']

    it('keeps strangers from creating rooms and from the library', async () => {
      expect((await request('/api/rooms', { method: 'POST' })).status).toBe(401)
      for (const path of library) {
        expect((await request(path)).status).toBe(403)
        // Naming the main room, or one that doesn't exist, is no way in.
        for (const room of ['main', 'ABCDEFGH', '']) {
          expect((await request(path, { headers: { [ROOM_HEADER]: room } })).status).toBe(403)
        }
      }
      expect(await (await request('/api/info')).json()).toMatchObject({ needsPassword: true })
      expect((await request('/api/health')).status).toBe(200)
    })

    it('rejects wrong passwords and made-up cookies', async () => {
      for (const wrong of ['', 'sing', 'Sing along', null, 1]) {
        const res = await login(wrong)
        expect(res.status).toBe(401)
        expect(res.headers.get('set-cookie')).toBeNull()
      }
      const headers = { Cookie: 'karaokej-host=sing along' }
      expect((await request('/api/rooms', { method: 'POST', headers })).status).toBe(401)
    })

    it('lets hosts in after logging in, and their guests with the room code alone', async () => {
      const res = await login('sing along')
      expect(res.status).toBe(204)
      const cookie = res.headers.get('set-cookie')!
      expect(cookie).toMatch(/HttpOnly/)
      expect(cookie).not.toContain('sing')
      const headers = { Cookie: cookie.split(';')[0]! }
      expect(await (await request('/api/info', { headers })).json()).toMatchObject({ needsPassword: false })
      for (const path of library) expect((await request(path, { headers })).status).toBe(200)

      const created = await request('/api/rooms', { method: 'POST', headers: { ...headers, ...json } })
      const { room } = (await created.json()) as NewRoom
      for (const path of library) {
        expect((await request(path, { headers: { [ROOM_HEADER]: room } })).status).toBe(200)
      }
    })

    it('keeps an HTTPS login apart from one over HTTP, and accepts both', async () => {
      const res = await request('/api/login', {
        method: 'POST',
        body: '{"password":"sing along"}',
        headers: { 'X-Forwarded-Proto': 'https' },
      })
      const secure = res.headers.get('set-cookie')!
      const plain = (await login('sing along')).headers.get('set-cookie')!
      expect(secure).toMatch(/; Secure/)
      expect(plain).not.toMatch(/; Secure/)
      // Browsers don't let a plain cookie replace a secure one of the same name.
      expect(secure.split('=')[0]).not.toBe(plain.split('=')[0])
      for (const cookie of [secure, plain]) {
        const info = await request('/api/info', { headers: { Cookie: cookie.split(';')[0]! } })
        expect(await info.json()).toMatchObject({ needsPassword: false })
      }
    })
  })

  it('serves the SPA for client routes', async () => {
    for (const path of ['/', '/screen', '/remote', '/r/ABCDEFGH/remote']) {
      const res = await get(path)
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('Karaokej')
      // Asked for every time, so that an upgrade shows up at once.
      expect(res.headers.get('cache-control')).toBe('no-cache')
    }
  })

  it('lets browsers keep built files, and has no answer for those of another version', async () => {
    const res = await get('/assets/index-abc.js')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('immutable')
    const old = await get('/assets/index-old.js')
    expect(old.status).toBe(404)
    expect(old.headers.get('cache-control')).toBeNull()
  })
})

describe('connections from other websites', () => {
  it('are refused, and the log says why once for each and only a few times', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { app } = await createTestApp(lib.root)
    const from = (origin: string) =>
      app.request('/ws?room=main', { headers: { origin, host: 'karaoke.lan:3000' } })

    for (const n of [1, 1, 2, 3, 4, 5, 6, 7]) {
      expect((await from(`https://evil${n}.example`)).status).toBe(403)
    }
    expect(warn.mock.calls.map(([line]) => String(line))).toEqual(
      [1, 2, 3, 4, 5].map(
        (n) =>
          `Refused a connection from https://evil${n}.example. If that is this app's own address, set KARAOKEJ_PUBLIC_URL to it.`,
      ),
    )
    warn.mockRestore()
  })
})
