import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  renameSync,
  statSync,
  utimesSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createApp, type AppDeps } from '../../server/app'
import { runCommand, type CommandContext } from '../../server/commands'
import { openDb, type Database } from '../../server/db/database'
import { Indexer } from '../../server/indexer'
import { RoomRegistry } from '../../server/rooms'
import { RoomStore } from '../../server/roomStore'
import { SongRepository, type SongRow } from '../../server/songs'
import { buildKfn, songIniText } from '../../src/kfn/buildKfn'
import type { ServerMessage, SessionState } from '../../src/shared/protocol'
import type { RoomCode } from '../../src/shared/rooms'
import { KfnEntryType } from '../../src/kfn/parseKfn'

/** The default time that a missing song stays. */
export const WEEK = Temporal.Duration.from({ hours: 7 * 24 })

/** The start of an MP3 and of an AVI file. */
export const MP3 = Uint8Array.of(0x49, 0x44, 0x33)
export const AVI = new TextEncoder().encode('RIFF\0\0\0\0AVI LIST')

export function kfnBytes(title: string, artist = '', album = '', music = MP3): Uint8Array {
  const ini = songIniText({ title, artist, musicFile: 'a.mp3', texts: ['la'], syncs: [100] })
  return buildKfn({
    header: { TITL: title, ARTS: artist, ALBM: album, SORC: '1,I,a.mp3' },
    entries: [
      { name: 'a.mp3', type: KfnEntryType.Music, data: music },
      { name: 'Song.ini', type: KfnEntryType.SongIni, data: new TextEncoder().encode(ini) },
    ],
  })
}

/** A throwaway library directory; files are written relative to it. */
/** Root ignores file permissions, so tests of them need a normal user. */
export const isRoot = process.getuid?.() === 0

/** Run while a file or folder has other permissions. */
export async function withMode<T>(path: string, mode: number, run: () => Promise<T>): Promise<T> {
  const before = statSync(path).mode
  chmodSync(path, mode)
  try {
    return await run()
  } finally {
    chmodSync(path, before)
  }
}

export function tempLibrary() {
  const root = mkdtempSync(join(tmpdir(), 'karaokej-lib-'))
  return {
    root,
    write(path: string, data: Uint8Array | string) {
      const abs = join(root, path)
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, data)
      return abs
    },
    /** Set the modification time of a file. */
    touch(path: string, time: Date) {
      utimesSync(join(root, path), time, time)
    },
    /** Keeps the file's contents and modification time. */
    move(from: string, to: string) {
      mkdirSync(dirname(join(root, to)), { recursive: true })
      renameSync(join(root, from), join(root, to))
    },
    remove(path: string) {
      rmSync(join(root, path))
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true })
    },
  }
}

/** Start a `karaokej` command. What it has printed so far is in `out`. */
export function startCommand(
  context: Pick<CommandContext, 'dbPath'> & Partial<CommandContext>,
  ...args: string[]
) {
  const out: string[] = []
  const err: string[] = []
  const exit = runCommand(args, {
    missingPeriod: WEEK,
    now: Temporal.Now.instant(),
    timeZone: 'UTC',
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    ...context,
  })
  return { out, done: exit.then((code) => ({ code, stdout: out.join('\n'), stderr: err.join('\n') })) }
}

/** An in-memory database with the songs s1 ("One") and s2 ("Two"). */
export function dbWithSongs() {
  const db = openDb(':memory:')
  db.prepare(
    `INSERT INTO songs (id, path, category, title, artist, album, size, mtime_ms, indexed_at)
     VALUES ('s1', 'A/one.kfn', 'A', 'One', 'Artist', '', 1, 1, 1), ('s2', 'A/two.kfn', 'A', 'Two', '', '', 1, 1, 1)`,
  ).run()
  return db
}

/** All that is stored about plays. */
export const storedPlays = (db: Database) =>
  db.prepare('SELECT * FROM song_plays ORDER BY song_id, month').all()

/** An indexed in-memory app over `root`, as server/index.ts wires it. */
export async function createTestApp(root: string, overrides: Partial<AppDeps> = {}) {
  const db = openDb(':memory:')
  const songs = new SongRepository(db)
  const rooms = new RoomRegistry({ songs, store: new RoomStore(db) })
  const onMoved = (moves: ReadonlyMap<string, SongRow>) => rooms.followMoves(moves)
  const indexer = new Indexer({ db, songs, root, missingPeriod: WEEK, onMoved })
  await indexer.scan()
  const app = createApp({
    db,
    songs,
    rooms,
    libraryRoot: root,
    publicUrl: null,
    ...overrides,
  })
  return { app, db, songs, indexer, rooms }
}

/** A client in a room of the registry: what it sends, and the last state it was sent. */
export function joinRoom(registry: RoomRegistry, room: RoomCode) {
  const states: SessionState[] = []
  const connection = registry.join(room, (json) => {
    const message = JSON.parse(json) as ServerMessage
    if (message.type === 'state') states.push(message.state)
  })
  if (!connection) throw new Error('No such room')
  return {
    send: (command: object) => connection.receive(JSON.stringify(command)),
    leave: connection.leave,
    state: () => states.at(-1)!,
  }
}
