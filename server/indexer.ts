import { createHash } from 'node:crypto'
import type { Dir } from 'node:fs'
import { open, opendir, realpath, stat, type FileHandle } from 'node:fs/promises'
import { basename, join, posix, relative, sep } from 'node:path'
import type { ScanStatus } from '../src/shared/protocol'
import {
  entryData,
  findEntry,
  KfnEntryType,
  KfnParseError,
  KfnTruncatedError,
  parseKfnDirectory,
  parseKfnHeader,
  type KfnMeta,
} from '../src/kfn/parseKfn'
import { sourceFile } from '../src/kfn/parseSongIni'
import { FORMAT_SCAN, unplayableFormat } from '../src/kfn/song'
import { errorMessage } from '../src/shared/errors'
import { folderOf } from '../src/shared/folders'
import { transaction, type Database } from './db/database'
import { initialScan } from '../src/shared/session'
import type { SongRepository, SongRow } from './songs'

const HEADER_READ_SIZES = [64 * 1024, 1024 * 1024]
const BATCH_SIZE = 200
const STAT_CONCURRENCY = 16
/** Modification time of a song that could not be read just now; never matches, so the next scan tries again. */
const UNREAD = -1

export interface FoundFile {
  /** Relative to the library root, with `/` separators. */
  path: string
  absPath: string
  size: number
  mtimeMs: number
}

export function songId(relPath: string): string {
  return createHash('sha1').update(relPath).digest('hex').slice(0, 12)
}

/** Whether a file or folder doesn't exist any more. After any other error, it may still be there. */
const isGone = (e: unknown): boolean =>
  e instanceof Error && 'code' in e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')

/**
 * Recursively find `.kfn` files, following symlinks but never visiting a directory twice.
 * An unreadable root throws; anything else that can't be read is skipped, and its path
 * (relative to the root, with `/` separators) goes to `onUnreadable`.
 */
export async function* walkLibrary(
  root: string,
  onUnreadable?: (path: string) => void,
): AsyncGenerator<FoundFile> {
  /** Where each folder was read, by its real path. */
  const seen = new Map<string, string>()
  /** Other links to a folder that was read already. */
  const links: { path: string; readAt: string }[] = []
  const unreadable: string[] = []
  const relPath = (abs: string) => relative(root, abs).split(sep).join('/')
  async function* walk(dir: string): AsyncGenerator<FoundFile> {
    let entries: Dir
    try {
      const real = await realpath(dir)
      const readAt = seen.get(real)
      if (readAt !== undefined) {
        // Not a link back into a folder it is in (`''` is the root): no song is known by such a path.
        if (readAt && !relPath(dir).startsWith(readAt + '/')) links.push({ path: relPath(dir), readAt })
        return
      }
      seen.set(real, relPath(dir))
      entries = await opendir(dir)
    } catch (e) {
      if (dir === root) throw e
      if (!isGone(e)) unreadable.push(relPath(dir))
      return
    }
    const subdirs: string[] = []
    const candidates: string[] = []
    try {
      for await (const entry of entries) {
        const abs = join(dir, entry.name)
        if (entry.isDirectory()) subdirs.push(abs)
        else if (entry.isSymbolicLink() || (entry.isFile() && entry.name.toLowerCase().endsWith('.kfn'))) {
          candidates.push(abs)
        }
      }
    } catch (e) {
      if (dir === root) throw e
      // Even ENOENT: some mounts need a look at each entry, and it may be only that one that's gone.
      unreadable.push(relPath(dir))
    }
    // One stat per file (also resolving symlinks), several at a time: each is a round trip on network mounts.
    const stats = await mapLimit(candidates, STAT_CONCURRENCY, (abs) =>
      stat(abs).catch((e: unknown) => {
        if (!isGone(e)) unreadable.push(relPath(abs))
        return null
      }),
    )
    for (const [i, abs] of candidates.entries()) {
      const s = stats[i]
      if (s?.isDirectory()) subdirs.push(abs)
      else if (s?.isFile() && abs.toLowerCase().endsWith('.kfn')) {
        yield {
          path: relPath(abs),
          absPath: abs,
          size: s.size,
          mtimeMs: Math.trunc(s.mtimeMs),
        }
      }
    }
    for (const sub of subdirs) yield* walk(sub)
  }
  yield* walk(root)
  // What couldn't be read in a folder can't be read by its other links either.
  for (const { path, readAt } of links) {
    const inside = unreadable.filter((u) => u === readAt || u.startsWith(readAt + '/'))
    for (const u of inside) unreadable.push(path + u.slice(readAt.length))
  }
  for (const path of unreadable) onUnreadable?.(path)
}

/** Map with at most `limit` promises in flight, preserving order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker))
  return results
}

async function readAt(fh: FileHandle, position: number, length: number): Promise<Uint8Array> {
  const buf = new Uint8Array(length)
  const { bytesRead } = await fh.read(buf, 0, length, position)
  return buf.subarray(0, bytesRead)
}

/**
 * The format of a song's music if browsers can't play it, or null if they can.
 * Song.ini says which entry the player takes, but reading that as well would slow
 * down the scan; so if there are several, none of them may be playable.
 */
async function readUnplayable(fh: FileHandle, start: Uint8Array): Promise<string | null> {
  const kfn = parseKfnDirectory(start)
  const source = findEntry(kfn, sourceFile(kfn.meta.source) ?? '')
  let format: string | null = null
  for (const music of kfn.entries.filter((e) => e === source || e.type === KfnEntryType.Music)) {
    const stored = await readAt(fh, kfn.dataStart + music.offset, Math.min(FORMAT_SCAN, music.storedLength))
    format = unplayableFormat({ name: music.name, data: entryData(music, stored, kfn.key) })
    if (!format) return null
  }
  return format
}

async function readSong(absPath: string): Promise<{ meta: KfnMeta; unplayable: string | null }> {
  const fh = await open(absPath, 'r')
  try {
    let meta: KfnMeta | undefined
    for (const size of HEADER_READ_SIZES) {
      const start = await readAt(fh, 0, size)
      try {
        meta = parseKfnHeader(start).meta
        return { meta, unplayable: await readUnplayable(fh, start) }
      } catch (e) {
        if (e instanceof KfnTruncatedError && start.length === size) continue
        if (!meta || !(e instanceof KfnParseError)) throw e
        break
      }
    }
    if (!meta) throw new KfnParseError('KFN header is too large')
    // The rest is damaged, but the song still has its title.
    return { meta, unplayable: null }
  } finally {
    await fh.close()
  }
}

export async function indexFile(file: FoundFile, now = Date.now()): Promise<SongRow> {
  const { category, subcategory } = folderOf(file.path)
  const fallbackTitle = basename(file.path).replace(/\.kfn$/i, '')
  const base = {
    id: songId(file.path),
    path: file.path,
    category,
    subcategory,
    size: file.size,
    mtime_ms: file.mtimeMs,
    indexed_at: now,
  }
  try {
    const { meta, unplayable } = await readSong(file.absPath)
    return {
      ...base,
      title: meta.title.trim() || fallbackTitle,
      artist: meta.artist.trim(),
      album: meta.album.trim(),
      error: null,
      unplayable,
    }
  } catch (e) {
    return {
      ...base,
      mtime_ms: e instanceof KfnParseError ? file.mtimeMs : UNREAD,
      title: fallbackTitle,
      artist: '',
      album: '',
      error: errorMessage(e),
      unplayable: null,
    }
  }
}

export interface IndexerOptions {
  db: Database
  songs: SongRepository
  root: string
  onStatus?: (status: ScanStatus) => void
  /** Parallel header reads; keep modest for network mounts. */
  concurrency?: number
  /** Rows written per transaction. */
  batchSize?: number
}

export interface ScanResult {
  found: number
  added: number
  updated: number
  removed: number
  unchanged: number
  /** Known songs that stay in the index although this scan couldn't reach them. */
  kept: number
  /** What couldn't be read, relative to the library root. Only what `kept` songs are in; sorted. */
  unreadable: string[]
}

/** The unreadable path that a song is, or is in. Whole names only: `Anime 2/x.kfn` is not in `Anime`. */
function blockedBy(path: string, unreadable: Set<string>): string | undefined {
  for (let p = path; p !== '.'; p = posix.dirname(p)) if (unreadable.has(p)) return p
  return undefined
}

/** Incremental library indexer: only new or changed files are opened. */
export class Indexer {
  private running: Promise<ScanResult> | null = null
  status: ScanStatus

  constructor(private readonly opts: IndexerOptions) {
    this.status = { ...initialScan, songCount: opts.songs.count() }
  }

  private update(patch: Partial<ScanStatus>): void {
    this.status = { ...this.status, ...patch }
    this.opts.onStatus?.(this.status)
  }

  /** Start a scan, or join the one already running. */
  scan(): Promise<ScanResult> {
    this.running ??= this.run().finally(() => {
      this.running = null
    })
    return this.running
  }

  private async run(): Promise<ScanResult> {
    const { db, songs, root, concurrency = 8, batchSize = BATCH_SIZE } = this.opts
    this.update({ running: true, done: 0, total: 0, lastError: null })
    try {
      const known = new Map(
        (db.prepare('SELECT path, size, mtime_ms FROM songs').all() as unknown as SongRow[]).map((r) => [
          r.path,
          r,
        ]),
      )
      const files: FoundFile[] = []
      const unreadable = new Set<string>()
      for await (const f of walkLibrary(root, (path) => unreadable.add(path))) {
        files.push(f)
        if (files.length % 100 === 0) this.update({ total: files.length })
      }
      this.update({ total: files.length })
      if (files.length === 0 && known.size > 0) {
        // Most likely an unmounted network share showing its empty mount point.
        throw new Error(`No .kfn files found in ${root}; keeping the existing index. Is the library mounted?`)
      }

      const result: ScanResult = {
        found: files.length,
        added: 0,
        updated: 0,
        removed: 0,
        unchanged: 0,
        kept: 0,
        unreadable: [],
      }
      const changed = files.filter((f) => {
        const row = known.get(f.path)
        if (row && row.size === f.size && row.mtime_ms === f.mtimeMs) {
          result.unchanged++
          return false
        }
        if (row) result.updated++
        else result.added++
        return true
      })
      let done = result.unchanged
      this.update({ done })

      const upsert = db.prepare(`
        INSERT INTO songs (id, path, category, subcategory, title, artist, album, size, mtime_ms, indexed_at, error, unplayable)
        VALUES (:id, :path, :category, :subcategory, :title, :artist, :album, :size, :mtime_ms, :indexed_at, :error, :unplayable)
        ON CONFLICT (path) DO UPDATE SET
          category = excluded.category, subcategory = excluded.subcategory,
          title = excluded.title, artist = excluded.artist,
          album = excluded.album, size = excluded.size, mtime_ms = excluded.mtime_ms,
          indexed_at = excluded.indexed_at, error = excluded.error,
          unplayable = excluded.unplayable`)
      // Read headers in parallel one chunk at a time, then write each chunk in a single transaction.
      for (let i = 0; i < changed.length; i += batchSize) {
        const rows = await mapLimit(changed.slice(i, i + batchSize), concurrency, (f) => indexFile(f))
        // What is known about a song is better than nothing.
        const read = rows.filter((r) => r.mtime_ms !== UNREAD || !known.has(r.path))
        transaction(db, () => read.forEach((r) => upsert.run({ ...r })))
        done += rows.length
        this.update({ done, songCount: songs.count() })
      }

      const present = new Set(files.map((f) => f.path))
      const missing = [...known.keys()].filter((p) => !present.has(p))
      const blockers = missing.map((p) => blockedBy(p, unreadable))
      const gone = missing.filter((_, i) => blockers[i] === undefined)
      result.kept = missing.length - gone.length
      result.unreadable = [...new Set(blockers.filter((b) => b !== undefined))].sort()
      const remove = db.prepare('DELETE FROM songs WHERE path = ?')
      transaction(db, () => gone.forEach((p) => remove.run(p)))
      result.removed = gone.length

      this.update({ running: false, done, songCount: songs.count(), lastFinishedAt: Date.now() })
      return result
    } catch (e) {
      this.update({ running: false, lastError: errorMessage(e) })
      throw e
    }
  }
}
