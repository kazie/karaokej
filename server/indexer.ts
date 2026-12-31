import { createHash } from 'node:crypto'
import type { Dir } from 'node:fs'
import { open, opendir, realpath, stat, type FileHandle } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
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
import { planScan, type KnownSong } from './scanPlan'
import type { SongRepository, SongRow } from './songs'

/** What is read first is also what the fingerprint is made of. */
const HEADER_READ_SIZES = [64 * 1024, 1024 * 1024]
const BATCH_SIZE = 200
const STAT_CONCURRENCY = 16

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

/** `length` bytes, or fewer at the end of the file. A mount may give less than asked for in one read. */
async function readAt(fh: FileHandle, position: number, length: number): Promise<Uint8Array> {
  const buf = new Uint8Array(length)
  let filled = 0
  while (filled < length) {
    const { bytesRead } = await fh.read(buf, filled, length - filled, position + filled)
    if (bytesRead === 0) break
    filled += bytesRead
  }
  return buf.subarray(0, filled)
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

/** What the file of a song says. If it is damaged, that is its `error`; if it can't be read just now, this throws. */
async function readSong(file: FoundFile) {
  const fh = await open(file.absPath, 'r')
  try {
    let fingerprint = ''
    let meta: KfnMeta | null = null
    let error = 'KFN header is too large'
    for (const size of HEADER_READ_SIZES) {
      const start = await readAt(fh, 0, size)
      fingerprint ||= createHash('sha1').update(`${file.size}:`).update(start).digest('hex')
      try {
        meta = parseKfnHeader(start).meta
        return { fingerprint, meta, unplayable: await readUnplayable(fh, start), error: null }
      } catch (e) {
        if (!(e instanceof KfnParseError)) throw e
        if (e instanceof KfnTruncatedError && start.length === size) continue
        error = e.message
        break
      }
    }
    // If only the rest is damaged, the song still has its title.
    return { fingerprint, meta, unplayable: null, error: meta ? null : error }
  } finally {
    await fh.close()
  }
}

export async function indexFile(file: FoundFile, now = Date.now()): Promise<SongRow> {
  const { category, subcategory } = folderOf(file.path)
  const { fingerprint, meta, unplayable, error } = await readSong(file).catch((e: unknown) => ({
    fingerprint: null,
    meta: null,
    unplayable: null,
    error: errorMessage(e),
  }))
  return {
    id: songId(file.path),
    path: file.path,
    category,
    subcategory,
    size: file.size,
    mtime_ms: file.mtimeMs,
    indexed_at: now,
    missing_since: null,
    fingerprint,
    title: meta?.title.trim() || basename(file.path).replace(/\.kfn$/i, ''),
    artist: meta?.artist.trim() ?? '',
    album: meta?.album.trim() ?? '',
    error,
    unplayable,
  }
}

export interface IndexerOptions {
  db: Database
  songs: SongRepository
  root: string
  /** How long a song whose file is gone stays, marked as missing; zero removes it at once. */
  missingPeriod: Temporal.Duration
  now?: () => Temporal.Instant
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
  /** Files that were renamed or moved to another folder. */
  moved: number
  removed: number
  /** Songs that this scan marked as missing. */
  missing: number
  /** Missing songs whose file is there again. */
  back: number
  unchanged: number
  /** Known songs that stay in the index although this scan couldn't reach them. */
  kept: number
  /** What couldn't be read, relative to the library root. Only what `kept` songs are in; sorted. */
  unreadable: string[]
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
    const {
      db,
      songs,
      root,
      missingPeriod,
      now = () => Temporal.Now.instant(),
      concurrency = 8,
      batchSize = BATCH_SIZE,
    } = this.opts
    this.update({ running: true, done: 0, total: 0, lastError: null })
    try {
      const select = db.prepare('SELECT path, size, mtime_ms, fingerprint, missing_since FROM songs')
      const known = new Map((select.all() as unknown as KnownSong[]).map((s) => [s.path, s]))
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

      const plan = planScan(known, files, unreadable)
      let done = files.length - plan.read.length
      this.update({ done })

      const upsert = db.prepare(`
        INSERT INTO songs (id, path, category, subcategory, title, artist, album, size, mtime_ms, indexed_at, error, unplayable, missing_since, fingerprint)
        VALUES (:id, :path, :category, :subcategory, :title, :artist, :album, :size, :mtime_ms, :indexed_at, :error, :unplayable, :missing_since, :fingerprint)
        ON CONFLICT (path) DO UPDATE SET
          category = excluded.category, subcategory = excluded.subcategory,
          title = excluded.title, artist = excluded.artist,
          album = excluded.album, size = excluded.size, mtime_ms = excluded.mtime_ms,
          indexed_at = excluded.indexed_at, error = excluded.error,
          unplayable = excluded.unplayable, missing_since = excluded.missing_since,
          fingerprint = excluded.fingerprint`)
      const remove = db.prepare('DELETE FROM songs WHERE path = ?')
      const mark = db.prepare('UPDATE songs SET missing_since = ? WHERE path = ?')
      const result: ScanResult = {
        found: files.length,
        added: 0,
        updated: 0,
        moved: 0,
        removed: 0,
        missing: 0,
        back: plan.back.length,
        unchanged: plan.unchanged,
        kept: plan.kept,
        unreadable: plan.unreadable,
      }
      // Their files are there, whatever the reading below finds out about them.
      transaction(db, () => plan.back.forEach((path) => mark.run(null, path)))

      // Read headers in parallel one chunk at a time, then write each chunk in a single transaction.
      for (let i = 0; i < plan.read.length; i += batchSize) {
        const rows = await mapLimit(plan.read.slice(i, i + batchSize), concurrency, (f) => indexFile(f))
        transaction(db, () => {
          for (const row of rows) {
            const old = known.get(row.path)
            plan.contents.add(row.fingerprint)
            // Only a file that holds something new for its path can be a song from elsewhere.
            const isNew = row.fingerprint !== null && row.fingerprint !== old?.fingerprint
            const from = isNew ? plan.gone.get(row.fingerprint)?.pop() : undefined
            if (from) {
              remove.run(from.path)
              result.moved++
            } else if (!old) result.added++
            else if (old.missing_since === null) result.updated++
            else result.back++
            // What is known about a song is better than nothing.
            if (row.fingerprint === null && old) mark.run(null, row.path)
            else upsert.run({ ...row })
          }
        })
        done += rows.length
        this.update({ done, songCount: songs.count() })
      }

      // Plain numbers: any period can be compared, however long.
      const time = now().epochMilliseconds
      const period = missingPeriod.total('milliseconds')
      transaction(db, () => {
        for (const song of [...plan.gone.values()].flat()) {
          // A copy of the song is there, so nothing is missing.
          const copied = song.fingerprint !== null && plan.contents.has(song.fingerprint)
          if (copied || time - (song.missing_since ?? time) >= period) {
            remove.run(song.path)
            result.removed++
          } else if (song.missing_since === null) {
            mark.run(time, song.path)
            result.missing++
          }
        }
      })

      this.update({ running: false, done, songCount: songs.count(), lastFinishedAt: Date.now() })
      return result
    } catch (e) {
      this.update({ running: false, lastError: errorMessage(e) })
      throw e
    }
  }
}
