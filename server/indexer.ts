import { createHash } from 'node:crypto'
import type { Dir } from 'node:fs'
import { open, opendir, realpath, stat, type FileHandle } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import type { ScanStatus } from '../src/shared/protocol'
import {
  CUT_IN_LIST,
  entryData,
  findEntry,
  incompleteReason,
  KfnEntryType,
  KfnParseError,
  KfnTruncatedError,
  parseKfnDirectory,
  parseKfnHeader,
  type KfnDirectory,
  type KfnMeta,
} from '../src/kfn/parseKfn'
import { sourceFile } from '../src/kfn/parseSongIni'
import { FORMAT_SCAN, unplayableFormat } from '../src/kfn/song'
import { errorMessage } from '../src/shared/errors'
import { folderOf } from '../src/shared/folders'
import { AuditLog, COUNTED_AS, type ScanStarter } from './auditLog'
import { transaction, type Database } from './db/database'
import { initialScan } from '../src/shared/session'
import { PlayCounts } from './plays'
import { planScan } from './scanPlan'
import type { SongRepository, SongRow } from './songs'

/** What is read first is also what the fingerprint is made of. */
const HEADER_READ_SIZES = [64 * 1024, 1024 * 1024]
const BATCH_SIZE = 200
const STAT_CONCURRENCY = 16
/** How many unreadable paths a failed scan names: its error also goes to screens and phones. */
const NAMED_PATHS = 5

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
export const isGone = (e: unknown): boolean =>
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
async function readUnplayable(fh: FileHandle, kfn: KfnDirectory): Promise<string | null> {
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
    /** Why the file is too short, if it is: the song has this error even where it has its title. */
    let incomplete: string | null = null
    let error = 'KFN header is too large'
    for (const size of HEADER_READ_SIZES) {
      const start = await readAt(fh, 0, size)
      fingerprint ||= createHash('sha1').update(`${file.size}:`).update(start).digest('hex')
      try {
        meta = parseKfnHeader(start).meta
        const kfn = parseKfnDirectory(start)
        incomplete = incompleteReason(kfn, file.size)
        return { fingerprint, meta, unplayable: await readUnplayable(fh, kfn), error: incomplete }
      } catch (e) {
        if (!(e instanceof KfnParseError)) throw e
        if (e instanceof KfnTruncatedError) {
          // A longer read may do, unless this one reached the end of the file.
          if (start.length === size && size < file.size) continue
          incomplete = CUT_IN_LIST
        }
        error = e.message
        break
      }
    }
    // Otherwise, if only the rest is damaged, the song still has its title and no error.
    return { fingerprint, meta, unplayable: null, error: incomplete ?? (meta ? null : error) }
  } finally {
    await fh.close()
  }
}

export async function indexFile(file: FoundFile, now = Date.now()): Promise<Omit<SongRow, 'added_at'>> {
  const { category, subcategory } = folderOf(file.path)
  const { fingerprint, meta, unplayable, error, read_error } = await readSong(file).then(
    (read) => ({ ...read, read_error: null }),
    (e: unknown) => ({
      fingerprint: null,
      meta: null,
      unplayable: null,
      error: null,
      read_error: errorMessage(e),
    }),
  )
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
    read_error,
    unplayable,
  }
}

/** How a scan ended. */
export type ScanOutcome = { result: ScanResult } | { error: unknown }

/** Why a scan that found no file fails, although songs are known. */
function nothingFound(root: string, unreadable: string[]): string {
  if (!unreadable.length) {
    // Most likely an unmounted network share showing its empty mount point.
    return `No .kfn files found in ${root}; keeping the existing index. Is the library mounted?`
  }
  const more = unreadable.length - NAMED_PATHS
  const named = unreadable.slice(0, NAMED_PATHS).join(', ') + (more > 0 ? ` and ${more} more` : '')
  return `No .kfn files could be read in ${root}; keeping the existing index. Couldn't read: ${named}`
}

export interface IndexerOptions {
  db: Database
  songs: SongRepository
  root: string
  /** How long a song whose file is gone stays, marked as missing; zero removes it at once. */
  missingPeriod: Temporal.Duration
  now?: () => Temporal.Instant
  onStatus?: (status: ScanStatus) => void
  /** Songs whose files were renamed or moved, by their old id; called once their new rows are in. */
  onMoved?: (songs: ReadonlyMap<string, SongRow>) => void
  /** Called once for each scan, however many wait for it. */
  onFinished?: (outcome: ScanOutcome) => void
  /** Parallel header reads; keep modest for network mounts. */
  concurrency?: number
  /** Rows written per transaction. */
  batchSize?: number
}

export interface ScanResult {
  found: number
  added: number
  /** Known files that are different, or can be read where they couldn't, or the other way around. */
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

/** What a song was and becomes; null where there is none. */
type SongChange = [before: SongRow | null, after: SongRow | null]

/** Incremental library indexer: only new or changed files are opened. */
export class Indexer {
  private running: Promise<ScanResult> | null = null
  status: ScanStatus
  private readonly log: AuditLog
  private readonly plays: PlayCounts

  constructor(private readonly opts: IndexerOptions) {
    this.log = new AuditLog(opts.db)
    // Also with counting off: earlier counts move with their song.
    this.plays = new PlayCounts(opts.db)
    this.status = { ...initialScan, songCount: opts.songs.count() }
  }

  private update(patch: Partial<ScanStatus>): void {
    this.status = { ...this.status, ...patch }
    this.opts.onStatus?.(this.status)
  }

  /** Start a scan, or join the one already running, whoever started that. */
  scan(startedBy: ScanStarter = 'manual'): Promise<ScanResult> {
    const { onFinished } = this.opts
    this.running ??= this.run(startedBy)
      .then(
        (result) => {
          onFinished?.({ result })
          return result
        },
        (error: unknown) => {
          onFinished?.({ error })
          throw error
        },
      )
      .finally(() => {
        this.running = null
      })
    return this.running
  }

  private async run(startedBy: ScanStarter): Promise<ScanResult> {
    const {
      db,
      songs,
      root,
      missingPeriod,
      now = () => Temporal.Now.instant(),
      concurrency = 8,
      batchSize = BATCH_SIZE,
    } = this.opts
    /** The time of this scan: what it logs and what it marks. */
    const startedAt = now().epochMilliseconds
    // Filled in as the scan goes, so that a failed one can say how far it got.
    const result: ScanResult = {
      found: 0,
      added: 0,
      updated: 0,
      moved: 0,
      removed: 0,
      missing: 0,
      back: 0,
      unchanged: 0,
      kept: 0,
      unreadable: [],
    }
    let scanId: number | undefined
    this.update({ running: true, done: 0, total: 0, lastError: null })
    try {
      scanId = this.log.startScan(startedBy, startedAt)
      const select = db.prepare('SELECT * FROM songs')
      const known = new Map((select.all() as unknown as SongRow[]).map((s) => [s.path, s]))
      const files: FoundFile[] = []
      const unreadable = new Set<string>()
      for await (const f of walkLibrary(root, (path) => unreadable.add(path))) {
        files.push(f)
        if (files.length % 100 === 0) this.update({ total: files.length })
      }
      this.update({ total: files.length })

      const plan = planScan(known, files, unreadable)
      result.found = files.length
      result.unchanged = plan.unchanged
      result.kept = plan.kept
      result.unreadable = plan.unreadable
      // After the plan, which says what couldn't be read, and before anything is changed.
      if (files.length === 0 && known.size > 0) throw new Error(nothingFound(root, plan.unreadable))
      let done = files.length - plan.read.length
      this.update({ done })

      const upsert = db.prepare(`
        INSERT INTO songs (id, path, category, subcategory, title, artist, album, size, mtime_ms, indexed_at, error, read_error, unplayable, missing_since, fingerprint, added_at)
        VALUES (:id, :path, :category, :subcategory, :title, :artist, :album, :size, :mtime_ms, :indexed_at, :error, :read_error, :unplayable, :missing_since, :fingerprint, :added_at)
        ON CONFLICT (path) DO UPDATE SET
          category = excluded.category, subcategory = excluded.subcategory,
          title = excluded.title, artist = excluded.artist,
          album = excluded.album, size = excluded.size, mtime_ms = excluded.mtime_ms,
          indexed_at = excluded.indexed_at, error = excluded.error, read_error = excluded.read_error,
          unplayable = excluded.unplayable, missing_since = excluded.missing_since,
          fingerprint = excluded.fingerprint, added_at = excluded.added_at`)
      const remove = db.prepare('DELETE FROM songs WHERE path = ?')
      /**
       * Make changes to songs in one transaction, each with its log entry, and count them once they are in.
       * This is the only way that a scan writes a song.
       */
      const write = (changes: SongChange[]) => {
        const moved = new Map<string, SongRow>()
        const kinds = transaction(db, () =>
          changes.map(([before, after]) => {
            if (before && before.path !== after?.path) {
              remove.run(before.path)
              if (after) {
                this.plays.move(before.id, after.id)
                moved.set(before.id, after)
              }
            }
            if (after) upsert.run({ ...after })
            return this.log.record(before, after, startedAt)
          }),
        )
        // Only a file that was read can turn out to be as it was.
        for (const kind of kinds) result[kind ? COUNTED_AS[kind] : 'unchanged']++
        if (moved.size) this.opts.onMoved?.(moved)
      }

      // Their files are there, whatever the reading below finds out about them.
      write(plan.back.map((song) => [song, { ...song, missing_since: null }]))

      // Read headers in parallel one chunk at a time, then write each chunk in a single transaction.
      for (let i = 0; i < plan.read.length; i += batchSize) {
        const rows = await mapLimit(plan.read.slice(i, i + batchSize), concurrency, (f) => indexFile(f))
        const changes: SongChange[] = []
        for (const row of rows) {
          const old = known.get(row.path) ?? null
          if (old && row.read_error !== null) {
            // What is known about a song is better than nothing.
            changes.push([old, { ...old, read_error: row.read_error, missing_since: null }])
            continue
          }
          plan.contents.add(row.fingerprint)
          // Only a file that holds something new for its path can be a song from elsewhere.
          const isNew = row.fingerprint !== null && row.fingerprint !== old?.fingerprint
          const from = isNew ? plan.gone.get(row.fingerprint)?.pop() : undefined
          // It took the place of another song. A row that was never read is this same file, not another.
          if (from && old?.fingerprint) changes.push([old, null])
          const before = from ?? old
          changes.push([before, { ...row, added_at: before ? before.added_at : startedAt }])
        }
        write(changes)
        done += rows.length
        this.update({ done, songCount: songs.count() })
      }

      // Plain numbers: any period can be compared, however long.
      const period = missingPeriod.total('milliseconds')
      const gone: SongChange[] = []
      for (const song of [...plan.gone.values()].flat()) {
        // A copy of the song is there, so nothing is missing.
        const copied = song.fingerprint !== null && plan.contents.has(song.fingerprint)
        if (copied || startedAt - (song.missing_since ?? startedAt) >= period) gone.push([song, null])
        else if (song.missing_since === null) gone.push([song, { ...song, missing_since: startedAt }])
      }
      write(gone)

      const finishedAt = now().epochMilliseconds
      this.log.deleteQuietScans(finishedAt)
      this.log.endScan(scanId, finishedAt, result)
      this.update({ running: false, done, songCount: songs.count(), lastFinishedAt: finishedAt })
      return result
    } catch (e) {
      try {
        if (scanId !== undefined) this.log.endScan(scanId, now().epochMilliseconds, result, errorMessage(e))
      } catch (logError) {
        console.error('Could not record the failed scan:', logError)
      }
      this.update({ running: false, lastError: errorMessage(e) })
      throw e
    }
  }
}
