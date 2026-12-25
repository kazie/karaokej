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
  staticDir: string
  adminToken: string | undefined
  password: string | undefined
}

/** Accepts fractions, which `Temporal.Duration` doesn't; anything else that isn't above 0 turns it off. */
function minutes(text: string | undefined): Temporal.Duration | null {
  const seconds = Math.round(Number(text) * 60)
  return seconds > 0 && Number.isFinite(seconds) ? Temporal.Duration.from({ seconds }) : null
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const library = env.KARAOKEJ_LIBRARY
  if (!library) throw new Error('KARAOKEJ_LIBRARY must point at the folder containing your .kfn files')
  const here = dirname(fileURLToPath(import.meta.url))
  return {
    libraryRoot: resolve(library),
    dbPath: resolve(env.KARAOKEJ_DB ?? 'data/karaokej.db'),
    port: Number(env.PORT ?? 3000),
    // Unset: Node listens on all interfaces, IPv6 and IPv4 where available.
    host: env.HOST || undefined,
    publicUrl: env.KARAOKEJ_PUBLIC_URL?.replace(/\/+$/, '') || null,
    rescanInterval: minutes(env.KARAOKEJ_RESCAN_MINUTES),
    staticDir: resolve(env.KARAOKEJ_STATIC_DIR ?? join(here, '..', 'dist')),
    adminToken: env.KARAOKEJ_ADMIN_TOKEN || undefined,
    password: env.KARAOKEJ_PASSWORD || undefined,
  }
}
