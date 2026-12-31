import { serve } from '@hono/node-server'
import { WebSocketServer } from 'ws'
import { createApp } from './app'
import type { ScanStarter } from './auditLog'
import { loadConfig, socketPathFrom } from './config'
import { serveControl } from './control'
import { openDb } from './db/database'
import { Indexer } from './indexer'
import { PlayCounts } from './plays'
import { ROOM_CLEANUP_INTERVAL, RoomRegistry } from './rooms'
import { RoomStore } from './roomStore'
import { SongRepository } from './songs'

const config = loadConfig()
const db = openDb(config.dbPath)
const songs = new SongRepository(db)
const plays = config.playStats ? new PlayCounts(db) : undefined
const rooms = new RoomRegistry({ songs, store: new RoomStore(db), plays })
const indexer = new Indexer({
  db,
  songs,
  root: config.libraryRoot,
  missingPeriod: config.missingPeriod,
  onStatus: (s) => rooms.setScan(s),
  onMoved: (moved) => rooms.followMoves(moved),
})

const app = createApp({ ...config, db, songs, rooms })

const wss = new WebSocketServer({ noServer: true })
let control: ReturnType<typeof serveControl> | undefined
const server = serve(
  { fetch: app.fetch, port: config.port, hostname: config.host, websocket: { server: wss } },
  (info) => {
    console.log(`Karaokej listening on port ${info.port}`)
    // Only now: a second server started by mistake on the same port fails above, and leaves the first one's socket.
    control = serveControl(socketPathFrom(config.dbPath), indexer)
  },
)

const HEARTBEAT = Temporal.Duration.from({ seconds: 30 })

const every = (interval: Temporal.Duration, run: () => void) =>
  setInterval(run, interval.total('milliseconds'))

// Drop WebSocket clients that stopped answering pings (e.g. a phone that went to sleep).
const alive = new WeakSet<object>()
wss.on('connection', (ws) => {
  alive.add(ws)
  ws.on('pong', () => alive.add(ws))
})
const heartbeat = every(HEARTBEAT, () => {
  for (const ws of wss.clients) {
    if (!alive.has(ws)) ws.terminate()
    else {
      alive.delete(ws)
      ws.ping()
    }
  }
})

function rescan(startedBy: ScanStarter) {
  indexer.scan(startedBy).then(
    (r) => {
      console.log(
        `Library indexed: ${r.found} files (${r.added} new, ${r.updated} changed, ${r.moved} moved, ` +
          `${r.back} back). Songs: ${r.missing} newly missing, ${r.removed} removed`,
      )
      if (r.kept > 0)
        console.warn(`Kept ${r.kept} songs this scan couldn't reach. Unreadable: ${r.unreadable.join(', ')}`)
    },
    (e: unknown) => console.error('Library scan failed:', e),
  )
}
rescan('startup')
const rescanTimer = config.rescanInterval && every(config.rescanInterval, () => rescan('timer'))

const roomTimer = every(ROOM_CLEANUP_INTERVAL, () => rooms.removeIdle())

function shutdown() {
  clearInterval(heartbeat)
  if (rescanTimer) clearInterval(rescanTimer)
  clearInterval(roomTimer)
  rooms.touchConnected()
  control?.close()
  for (const ws of wss.clients) ws.terminate()
  server.close(() => {
    db.close()
    process.exit(0)
  })
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
