import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface Config {
  libraryRoot: string
  dbPath: string
  port: number
  host: string | undefined
  publicUrl: string | null
  /** How often to re-index the library; null for only at startup and on request. */
  rescanInterval: Temporal.Duration | null
  /** How long a song whose file is gone stays, marked as missing, before a scan removes it. */
  missingPeriod: Temporal.Duration
  staticDir: string
  /** Whether to count how often songs are played. */
  playStats: boolean
  password: string | undefined
}

/** About 24.8 days. With a longer interval than a timer can hold, `setInterval` runs every millisecond. */
const LONGEST_INTERVAL_SECONDS = Math.floor((2 ** 31 - 1) / 1000)

/** Accepts fractions, which `Temporal.Duration` doesn't; anything else that isn't above 0 turns it off. */
function minutes(text: string | undefined): Temporal.Duration | null {
  const value = Number(text)
  const seconds = Math.round(value * 60)
  // The minutes, not the seconds: a huge number of minutes is a long interval, although its seconds overflow.
  return seconds > 0 && Number.isFinite(value)
    ? Temporal.Duration.from({ seconds: Math.min(seconds, LONGEST_INTERVAL_SECONDS) })
    : null
}

/** 7 days when unset or empty. Accepts fractions, so it counts in milliseconds. */
export function missingPeriodFrom(env: NodeJS.ProcessEnv): Temporal.Duration {
  const text = env.KARAOKEJ_MISSING_DAYS
  const days = text?.trim() ? Number(text) : 7
  // Guessing what was meant could remove songs.
  if (!Number.isFinite(days) || days < 0) {
    throw new Error(
      `KARAOKEJ_MISSING_DAYS must be a number of days, 0 or more (e.g. 7 or 0.5), not "${text}"`,
    )
  }
  // Longer than this is more than a `Temporal.Duration` can hold, and as good as forever.
  const milliseconds = Math.min(Math.round(days * 86_400_000), Number.MAX_SAFE_INTEGER)
  return Temporal.Duration.from({ milliseconds })
}

/** On when unset or empty. */
function playStatsFrom(env: NodeJS.ProcessEnv): boolean {
  const text = env.KARAOKEJ_PLAY_STATS
  if (!text || text === 'on') return true
  if (text === 'off') return false
  // Someone who writes "false" must not think that counting is off.
  throw new Error(`KARAOKEJ_PLAY_STATS must be "on" or "off", not "${text}"`)
}

/** Where the database is. */
export const dbPathFrom = (env: NodeJS.ProcessEnv): string => resolve(env.KARAOKEJ_DB ?? 'data/karaokej.db')

/** The socket that the `karaokej` command reaches the running server through: next to the database. */
export const socketPathFrom = (dbPath: string): string => `${dbPath}.sock`

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const library = env.KARAOKEJ_LIBRARY
  if (!library) throw new Error('KARAOKEJ_LIBRARY must point at the folder containing your .kfn files')
  const here = dirname(fileURLToPath(import.meta.url))
  return {
    libraryRoot: resolve(library),
    dbPath: dbPathFrom(env),
    port: Number(env.PORT ?? 3000),
    // Unset: Node listens on all interfaces, IPv6 and IPv4 where available.
    host: env.HOST || undefined,
    publicUrl: env.KARAOKEJ_PUBLIC_URL?.replace(/\/+$/, '') || null,
    rescanInterval: minutes(env.KARAOKEJ_RESCAN_MINUTES),
    missingPeriod: missingPeriodFrom(env),
    staticDir: resolve(env.KARAOKEJ_STATIC_DIR ?? join(here, '..', 'dist')),
    playStats: playStatsFrom(env),
    password: env.KARAOKEJ_PASSWORD || undefined,
  }
}
