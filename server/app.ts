import { createReadStream, existsSync } from 'node:fs'
import { opendir, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { upgradeWebSocket } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bearerAuth } from 'hono/bearer-auth'
import { bodyLimit } from 'hono/body-limit'
import type { NewRoom, NewRoomRequest, ServerInfo } from '../src/shared/protocol'
import { WS_PATH } from '../src/shared/protocol'
import {
  MAIN_ROOM,
  parseRoomCode,
  REFUSAL_CLOSE_CODES,
  ROOM_HEADER,
  type RoomCode,
  type RoomRefusal,
} from '../src/shared/rooms'
import { parseSettings } from '../src/shared/settings'
import { HostAccess } from './access'
import type { Database } from './db/database'
import type { Indexer } from './indexer'
import type { RoomConnection, RoomRegistry } from './rooms'
import type { SongRepository } from './songs'

export interface AppDeps {
  db: Database
  songs: SongRepository
  indexer: Indexer
  rooms: RoomRegistry
  libraryRoot: string
  publicUrl: string | null
  /** Required by `POST /api/library/rescan`; the endpoint doesn't exist without it. */
  adminToken?: string
  /** Needed to create rooms and use the main room; without one, anyone can. */
  password?: string
  staticDir?: string
}

async function hasEntries(dir: string): Promise<boolean> {
  try {
    const d = await opendir(dir)
    const first = await d.read()
    await d.close()
    return first !== null
  } catch {
    return false
  }
}

export function createApp(deps: AppDeps): Hono {
  const { db, songs, indexer, rooms, libraryRoot, adminToken } = deps
  const app = new Hono()
  const access = new HostAccess(deps.password)
  const smallBody = bodyLimit({ maxSize: 10 * 1024 })

  /** Why this browser may not enter a room, or null when it may. */
  const refusal = (c: Context, room: RoomCode | null): RoomRefusal | null => {
    if (!room || !rooms.has(room)) return 'not-found'
    return room === MAIN_ROOM && !access.isHost(c) ? 'password' : null
  }

  /** The library is for hosts, and for guests of a room. */
  const libraryAccess: MiddlewareHandler = async (c, next) => {
    const room = parseRoomCode(c.req.header(ROOM_HEADER) ?? '')
    if (!access.isHost(c) && refusal(c, room)) return c.json({ error: 'Join a room first' }, 403)
    await next()
  }
  app.use('/api/songs/*', libraryAccess)
  app.use('/api/categories', libraryAccess)

  app.get('/api/health', async (c) => {
    let dbOk = false
    try {
      db.prepare('SELECT 1').get()
      dbOk = true
    } catch {
      /* reported below */
    }
    // An empty library folder while songs are indexed usually means an unmounted share.
    const libraryReachable =
      (await stat(libraryRoot).then(
        (s) => s.isDirectory(),
        () => false,
      )) &&
      ((await hasEntries(libraryRoot)) || songs.count() === 0)
    const ok = dbOk && libraryReachable
    return c.json({ ok, db: dbOk, libraryReachable }, ok ? 200 : 503)
  })

  app.get('/api/info', (c) =>
    c.json<ServerInfo>({ publicUrl: deps.publicUrl, needsPassword: !access.isHost(c) }),
  )

  app.get('/api/songs', (c) =>
    c.json(
      songs.search({
        q: c.req.query('q'),
        category: c.req.query('category'),
        subcategory: c.req.query('subcategory'),
        // Missing or invalid values fall back to the repository's defaults.
        offset: Number(c.req.query('offset')),
        limit: Number(c.req.query('limit')),
      }),
    ),
  )

  app.get('/api/categories', (c) => c.json(songs.categories()))

  app.get('/api/songs/:id/file', async (c) => {
    const row = songs.byId(c.req.param('id'))
    const root = resolve(libraryRoot)
    const abs = row && resolve(root, row.path)
    if (!abs?.startsWith(root + sep)) return c.json({ error: 'Song not found' }, 404)
    const info = await stat(abs).catch(() => null)
    if (!info?.isFile()) return c.json({ error: 'File is no longer available' }, 410)
    const body = Readable.toWeb(createReadStream(abs)) as ReadableStream<Uint8Array>
    return new Response(body, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(info.size),
        'Cache-Control': 'private, max-age=3600',
      },
    })
  })

  if (adminToken) {
    app.post('/api/library/rescan', bearerAuth({ token: adminToken }), (c) => {
      indexer.scan().catch(() => {
        /* failure is recorded in indexer.status */
      })
      return c.json(indexer.status, 202)
    })
  }

  app.post('/api/login', smallBody, async (c) => {
    const body = await c.req.json<{ password?: unknown } | null>().catch(() => null)
    return access.login(c, body?.password) ? c.body(null, 204) : c.json({ error: 'Wrong password' }, 401)
  })

  app.post('/api/rooms', smallBody, async (c) => {
    if (!access.isHost(c)) return c.json({ error: 'Password needed' }, 401)
    // Browsers don't let other websites send this type, so they can't create rooms through a visitor.
    if (!c.req.header('content-type')?.startsWith('application/json')) {
      return c.json({ error: 'Expected JSON' }, 415)
    }
    // Settings remembered by an older version of the app may not all be valid any more; those are ignored.
    const body = await c.req.json<Partial<NewRoomRequest> | null>().catch(() => null)
    const room = rooms.create(parseSettings(body?.settings))
    return room ? c.json<NewRoom>({ room }, 201) : c.json({ error: 'Too many rooms' }, 503)
  })

  app.get(
    WS_PATH,
    upgradeWebSocket((c) => {
      const room = parseRoomCode(c.req.query('room') ?? MAIN_ROOM)
      // Read now: the request is gone by the time the socket opens.
      const refused = refusal(c, room)
      let connection: RoomConnection | null = null
      return {
        onOpen(_event, ws) {
          connection = refused || !room ? null : rooms.join(room, (json) => ws.send(json))
          if (connection) return
          // The room can also have been removed since the request.
          const reason = refused ?? 'not-found'
          ws.close(REFUSAL_CLOSE_CODES[reason], reason)
        },
        onMessage(event) {
          connection?.receive(String(event.data))
        },
        onClose() {
          connection?.leave()
        },
      }
    }),
  )

  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404))

  const { staticDir } = deps
  if (staticDir && existsSync(join(staticDir, 'index.html'))) {
    const cache = (value: string) => (_path: string, c: Context) => c.header('Cache-Control', value)
    // Built files get a new name whenever they change, so browsers can keep them. One from an
    // older version is missing: answering with the page instead would only confuse the browser.
    const forever = cache('public, max-age=31536000, immutable')
    app.use('/assets/*', serveStatic({ root: staticDir, onFound: forever }))
    app.all('/assets/*', (c) => c.notFound())
    // Browsers have to ask for the page every time; otherwise they keep running an old version
    // after an upgrade.
    const always = cache('no-cache')
    app.use('/*', serveStatic({ root: staticDir, onFound: always }))
    // Client-side routes (/screen, /r/…) fall back to the SPA.
    app.get('/*', serveStatic({ root: staticDir, path: 'index.html', onFound: always }))
  }

  return app
}
