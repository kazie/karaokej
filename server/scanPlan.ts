/** What a scan has to do, worked out from what is already known about songs and files: no disk, no database. */

import { posix } from 'node:path'
import type { FoundFile } from './indexer'
import type { SongRow } from './songs'

export type KnownSong = Pick<SongRow, 'path' | 'size' | 'mtime_ms' | 'fingerprint' | 'missing_since'>

/** What a scan knows about every file and known song, before it opens any file. */
export interface ScanPlan {
  /** New files, known files whose size or time differ, and those that no scan could read yet. */
  read: FoundFile[]
  /** Paths of marked songs whose file is there again, unchanged. */
  back: string[]
  /** Songs whose file is gone, marked already or not, by fingerprint. The scan takes out those that moved. */
  gone: Map<string | null, KnownSong[]>
  /** Fingerprints of the files that are there. The scan adds those of the files it reads. */
  contents: Set<string | null>
  unchanged: number
  /** Known songs whose file the scan couldn't reach. */
  kept: number
  /** What those songs are in, relative to the library root; sorted. */
  unreadable: string[]
}

/** The unreadable path that a song is, or is in. Whole names only: `Anime 2/x.kfn` is not in `Anime`. */
function blockedBy(path: string, unreadable: Set<string>): string | undefined {
  for (let p = path; p !== '.'; p = posix.dirname(p)) if (unreadable.has(p)) return p
  return undefined
}

export function planScan(
  known: Map<string, KnownSong>,
  files: FoundFile[],
  unreadable: Set<string>,
): ScanPlan {
  const read: FoundFile[] = []
  const back: string[] = []
  const contents = new Set<string | null>()
  let unchanged = 0
  for (const file of files) {
    const song = known.get(file.path)
    if (!song?.fingerprint || song.size !== file.size || song.mtime_ms !== file.mtimeMs) {
      read.push(file)
      continue
    }
    contents.add(song.fingerprint)
    if (song.missing_since === null) unchanged++
    else back.push(song.path)
  }

  const present = new Set(files.map((f) => f.path))
  const byFingerprint = new Map<string | null, KnownSong[]>()
  const blockers = new Set<string>()
  let kept = 0
  for (const song of known.values()) {
    if (present.has(song.path)) continue
    const blocker = blockedBy(song.path, unreadable)
    if (blocker === undefined) {
      const same = byFingerprint.get(song.fingerprint)
      if (same) same.push(song)
      else byFingerprint.set(song.fingerprint, [song])
    } else {
      blockers.add(blocker)
      kept++
    }
  }

  return {
    read,
    back,
    gone: byFingerprint,
    contents,
    unchanged,
    kept,
    unreadable: [...blockers].sort(),
  }
}
