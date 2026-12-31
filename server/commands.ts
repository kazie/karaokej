/** The commands of `karaokej`, apart from the process so that they can be called from tests. */

import { posix } from 'node:path'
import { parseArgs, type ParseArgsOptionDescriptor } from 'node:util'
import { errorMessage } from '../src/shared/errors'
import { CHANGE_KINDS, type ChangeKind } from './auditLog'
import { socketPathFrom } from './config'
import { requestScan } from './control'
import { openExistingDb, transaction, type Database } from './db/database'
import type { ScanResult } from './indexer'
import {
  cleanLog,
  logReport,
  problemsReport,
  scanReport,
  statsReport,
  type LogEntry,
  type ProblemsReport,
  type ScanEntry,
  type StatsReport,
} from './reports'

export interface CommandContext {
  dbPath: string
  missingPeriod: Temporal.Duration
  now: Temporal.Instant
  timeZone: string
  out: (text: string) => void
  err: (text: string) => void
}

/** A wrong command or option. */
class UsageError extends Error {}

const OPTIONS = {
  since: {
    type: 'string',
    arg: '<time>',
    help: 'Only this period: a number and h, d, w, m (months) or y, such as 7d',
  },
  kind: {
    type: 'string',
    multiple: true,
    arg: '<kind>',
    help: `${CHANGE_KINDS.join(', ')}. Can be repeated`,
  },
  folder: { type: 'string', arg: '<path>', help: 'Only files in this folder or below it' },
  limit: { type: 'string', arg: '<n>', help: '50 unless given. 0 shows all' },
  scans: { type: 'boolean', arg: '', help: 'The scans instead of the files' },
  before: { type: 'string', arg: '<time>', help: 'Remove what is older than this, such as 1y' },
  all: { type: 'boolean', arg: '', help: 'Remove everything' },
  yes: { type: 'boolean', arg: '', help: 'Really remove. Without it, only says how much that would be' },
  json: { type: 'boolean', arg: '', help: 'Print JSON, with times in UTC (not with log clean)' },
  help: { type: 'boolean', arg: '', help: 'Show this' },
} as const satisfies Record<string, ParseArgsOptionDescriptor & { arg: string; help: string }>

const parse = (args: string[]) => parseArgs({ args, options: OPTIONS, allowPositionals: true })
type Values = ReturnType<typeof parse>['values']

interface Output {
  /** For `--json`. */
  data: unknown
  /** For text. */
  lines: string[]
}

interface Command {
  summary: string
  options: readonly (keyof typeof OPTIONS)[]
  /** `say` prints a line before the result is there. */
  run: (values: Values, context: CommandContext, say: (line: string) => void) => Output | Promise<Output>
}

/** Ask the database in one transaction, so that the numbers agree with each other while the server writes. */
function query<T>({ dbPath }: CommandContext, ask: (db: Database) => T, { write = false } = {}): T {
  const db = openExistingDb(dbPath, { write })
  try {
    // On a connection that only reads, `BEGIN IMMEDIATE` takes no write lock.
    return transaction(db, () => ask(db))
  } finally {
    db.close()
  }
}

const UNITS = { h: 'hours', d: 'days', w: 'weeks', m: 'months', y: 'years' } as const

/** The time that is `text` before now, counted on the calendar of the time zone. */
function ago(option: string, text: string, { now, timeZone }: CommandContext): Temporal.Instant {
  const match = /^(\d+)([hdwmy])$/.exec(text)
  if (match) {
    const zoned = now.toZonedDateTimeISO(timeZone)
    try {
      return zoned.subtract({ [UNITS[match[2] as keyof typeof UNITS]]: Number(match[1]) }).toInstant()
    } catch (e) {
      // Further back than any date.
      if (!(e instanceof RangeError)) throw e
    }
  }
  throw new UsageError(`${option} must be a number with h, d, w, m (months) or y, such as 7d, not "${text}"`)
}

function changeKind(text: string): ChangeKind {
  const kind = CHANGE_KINDS.find((k) => k === text)
  if (!kind) throw new UsageError(`--kind must be one of ${CHANGE_KINDS.join(', ')}, not "${text}"`)
  return kind
}

function limitFrom(text = '50'): number {
  const limit = Number(text)
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(limit)) {
    throw new UsageError(`--limit must be a whole number, 0 or more, not "${text}"`)
  }
  return limit
}

const number = (n: number) => n.toLocaleString('en-US')
const plural = (n: number, one: string, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`

function size(bytes: number): string {
  const units = ['B', 'kB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 999.95 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return `${unit ? value.toFixed(1) : value} ${units[unit]}`
}

const date = (at: Temporal.Instant, timeZone: string) =>
  at.toZonedDateTimeISO(timeZone).toPlainDate().toString()

/** As `2026-12-30 21:04`. */
const dateTime = (at: Temporal.Instant, timeZone: string) =>
  at.toZonedDateTimeISO(timeZone).toPlainDateTime().toString({ smallestUnit: 'minute' }).replace('T', ' ')

/** What is worth reading about a change, besides its path. */
function notes({ kind, details }: LogEntry): string {
  if (!details) return ''
  const said: string[] = []
  // What is wrong with the file comes first.
  for (const field of ['error', 'read_error'] as const) {
    const now = details[field]?.[1]
    if (now) said.push(now)
  }
  for (const field of ['title', 'artist', 'album'] as const) {
    const change = details[field]
    if (change) said.push(`${field}: "${change[0]}" → "${change[1]}"`)
  }
  const format = details.unplayable?.[1]
  if (format) said.push(`music browsers can't play: ${format}`)
  // A moved file is the same one, whatever its date says.
  if (!said.length && kind !== 'moved' && (details.size || details.mtime_ms)) said.push('file replaced')
  return said.join(', ')
}

function logLines(entries: LogEntry[], timeZone: string): string[] {
  const rows = entries.map((entry) => {
    const from = entry.details?.path?.[0]
    return {
      entry,
      moved: from !== undefined,
      path: from === undefined ? entry.path : `${from} → ${entry.path}`,
      notes: notes(entry),
    }
  })
  // The notes line up, after the paths of the files that stayed where they were.
  const width = rows.reduce((max, r) => (r.moved || !r.notes ? max : Math.max(max, r.path.length)), 0)
  return rows.map(({ entry, path, notes }) => {
    const line = `${dateTime(entry.at, timeZone)}  ${entry.kind.padEnd(9)}`
    return line + (notes ? `${path.padEnd(width)}  ${notes}` : path)
  })
}

function duration(from: Temporal.Instant, to: Temporal.Instant): string {
  const seconds = Math.floor(from.until(to).total('seconds'))
  if (seconds < 1) return 'under 1 s'
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

/** Those that aren't 0, such as `1 added, 2 moved`. */
const countList = (counts: [name: string, n: number][], none: string) =>
  counts.flatMap(([name, n]) => (n ? [`${number(n)} ${name}`] : [])).join(', ') || none

const SCAN_COUNTS = [
  ['added', 'added'],
  ['updated', 'changed'],
  ['moved', 'moved'],
  ['back', 'back'],
  ['missing', 'missing'],
  ['removed', 'removed'],
  ['kept', 'kept that could not be reached'],
] as const

/** When it started, what started it, how long it took and how it went. */
function scanParts(scan: ScanEntry, timeZone: string): string[] {
  const started = [dateTime(scan.startedAt, timeZone), scan.startedBy]
  if (!scan.finishedAt) return [...started, 'not finished']
  const counts = countList(
    SCAN_COUNTS.map(([count, name]) => [name, scan[count]]),
    'no changes',
  )
  const outcome: string[] = []
  // A scan that failed before it found anything has no counts to tell.
  if (!scan.error || scan.found) {
    outcome.push(`${plural(scan.found, 'file')}: ${counts}`)
  }
  if (scan.error) outcome.push(`failed: ${scan.error}`)
  return [...started, duration(scan.startedAt, scan.finishedAt), outcome.join('; ')]
}

/** `scanParts` in columns. */
function scanLine(scan: ScanEntry, timeZone: string): string {
  const widths = [16, 7, 9]
  return scanParts(scan, timeZone)
    .map((part, i) => part.padEnd(widths[i] ?? 0))
    .join('  ')
}

/** The lines, then a blank one and how many of all there are they show. */
function page(lines: string[], total: number, note = ''): string[] {
  const footer = `Showing ${number(lines.length)} of ${number(total)}.${note}`
  return lines.length ? [...lines, '', footer] : [footer]
}

function statsLines(stats: StatsReport, timeZone: string): string[] {
  const folders = stats.folders.map(({ folder, songs }) => [folder || '(no folder)', number(songs)] as const)
  const nameWidth = Math.max(0, ...folders.map(([name]) => name.length))
  const countWidth = Math.max(0, ...folders.map(([, songs]) => songs.length))
  return [
    `Songs: ${number(stats.songs)} (${size(stats.bytes)})`,
    ...folders.map(([name, songs]) => `  ${name.padEnd(nameWidth)}  ${songs.padStart(countWidth)}`),
    `Rooms: ${number(stats.rooms)}`,
    `Last scan: ${stats.lastScan ? scanParts(stats.lastScan, timeZone).join(', ') : 'none'}`,
    `Changes in the last 7 days: ${countList(Object.entries(stats.changes.last7Days), 'none')}`,
    `Changes in the last 30 days: ${countList(Object.entries(stats.changes.last30Days), 'none')}`,
  ]
}

function problemLines(problems: ProblemsReport, timeZone: string): string[] {
  const groups: [title: string, rows: string[]][] = [
    ['Damaged files', problems.damaged.map((s) => `${s.path}  ${s.error}`)],
    [
      'Missing',
      problems.missing.map(({ path, since, removedFrom }) => {
        const removal = removedFrom ? `, a scan removes it from ${date(removedFrom, timeZone)}` : ''
        return `${path}  since ${date(since, timeZone)}${removal}`
      }),
    ],
    ["Can't be read just now", problems.unreadable.map((s) => `${s.path}  ${s.error}`)],
    ["Music that browsers can't play", problems.unplayable.map((s) => `${s.path}  ${s.format}`)],
    ['Not reached by the last scan', problems.unreached],
  ]
  const lines = groups.flatMap(([title, rows]) =>
    rows.length ? ['', `${title} (${number(rows.length)}):`, ...rows.map((row) => `  ${row}`)] : [],
  )
  // Nothing else here can be trusted to be up to date.
  if (problems.lastScanError) lines.unshift('', 'The last scan failed:', `  ${problems.lastScanError}`)
  return lines.length ? lines.slice(1) : ['No problems.']
}

const COMMANDS: Record<string, Command> = {
  log: {
    summary: 'What happened to the song files, newest first',
    options: ['since', 'kind', 'folder', 'limit', 'scans', 'json'],
    run(values, context) {
      const since = values.since === undefined ? undefined : ago('--since', values.since, context)
      const kinds = (values.kind ?? []).map(changeKind)
      const limit = limitFrom(values.limit)
      if (values.scans) {
        if (values.kind || values.folder !== undefined) {
          throw new UsageError("--scans can't be combined with --kind or --folder")
        }
        const data = query(context, (db) => scanReport(db, { since, limit }))
        const lines = data.scans.map((scan) => scanLine(scan, context.timeZone))
        return { data, lines: page(lines, data.total) }
      }
      // Stored paths are relative to the library: `./Anime` and `/Anime/` mean `Anime`.
      const folder = values.folder === undefined ? undefined : posix.resolve('/', values.folder).slice(1)
      const data = query(context, (db) => logReport(db, { since, kinds, folder, limit }))
      const songs = plural(data.notShownExisting, 'song that was', 'songs that were')
      const note = data.notShownExisting
        ? ` Not shown: ${songs} already there when logging started (--kind existing).`
        : ''
      return { data, lines: page(logLines(data.entries, context.timeZone), data.total, note) }
    },
  },
  'log clean': {
    summary: 'Remove old entries and scans from the log (needs --before or --all)',
    options: ['before', 'all', 'yes'],
    run(values, context) {
      if ((values.before === undefined) === !values.all) {
        throw new UsageError('log clean needs either --before <time> or --all')
      }
      const before = values.before === undefined ? 'all' : ago('--before', values.before, context)
      // Without --yes it only counts, and then it mustn't hold up the server's writes.
      const write = !!values.yes
      const data = query(context, (db) => cleanLog(db, before, write), { write })
      const what = `${plural(data.entries, 'log entry', 'log entries')} and ${plural(data.scans, 'scan')}`
      return { data, lines: [write ? `Removed ${what}.` : `Would remove ${what}. Add --yes to remove them.`] }
    },
  },
  stats: {
    summary: 'Songs, rooms, the last scan and how much has changed',
    options: ['json'],
    run(_values, context) {
      const now = context.now.toZonedDateTimeISO(context.timeZone)
      const data = query(context, (db) => statsReport(db, now))
      return { data, lines: statsLines(data, context.timeZone) }
    },
  },
  problems: {
    summary: 'Songs that need attention',
    options: ['json'],
    run(_values, context) {
      const data = query(context, (db) => problemsReport(db, context.missingPeriod))
      return { data, lines: problemLines(data, context.timeZone) }
    },
  },
  rescan: {
    summary: 'Read the library now, and say what changed',
    options: ['json'],
    async run(_values, context, say) {
      const from = Temporal.Now.instant()
      const data = await requestScan(socketPathFrom(context.dbPath), (joined) => {
        say(
          joined
            ? 'A scan is already running. Waiting for it; files added after it started may need another one.'
            : 'Scanning…',
        )
      })
      return { data, lines: rescanLines(data, duration(from, Temporal.Now.instant())) }
    },
  },
}

function rescanLines(result: ScanResult, took: string): string[] {
  const { found, added, updated, moved, missing, back, removed, kept, unreadable } = result
  const counts =
    `${number(added)} added, ${number(updated)} changed, ${number(moved)} moved, ` +
    `${number(missing)} missing, ${number(back)} back, ${number(removed)} removed`
  const lines = [`Done in ${took}: ${plural(found, 'file')}, ${counts}.`]
  if (kept) {
    lines.push(`Kept ${plural(kept, 'song')} that couldn't be reached. Couldn't read:`)
    lines.push(...unreadable.map((path) => `  ${path}`))
  }
  return lines
}

function helpLines(): string[] {
  const option = (name: keyof typeof OPTIONS) => {
    const { arg, help } = OPTIONS[name]
    return `      ${`--${name} ${arg}`.padEnd(17)}${help}`
  }
  return [
    'karaokej: look after a Karaokej server',
    '',
    'Usage: karaokej <command> [options]',
    '',
    'Commands:',
    ...Object.entries(COMMANDS).flatMap(([name, { summary, options }]) => [
      `  ${name.padEnd(11)}${summary}`,
      ...options.filter((o) => o !== 'json').map(option),
    ]),
    '',
    'Every command:',
    option('json'),
    option('help'),
  ]
}

// Titles, paths and errors come from other people's files. Control characters could change the terminal, and the
// ones for text direction could make a line read as something else.
const printable = (line: string) => line.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '\ufffd')

/** JSON leaves some of those characters as they are; written as escapes, they mean the same. */
const printableJson = (data: unknown) =>
  JSON.stringify(data, null, 2).replace(
    /[\u007f-\u009f]|\p{Bidi_Control}/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )

function commandFrom(positionals: string[], values: Values): Command {
  if (!positionals.length) throw new UsageError('Missing command')
  const name = positionals.join(' ')
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
  if (!command) throw new UsageError(`Unknown command "${name}"`)
  for (const option of Object.keys(values) as (keyof typeof OPTIONS)[]) {
    if (!command.options.includes(option)) throw new UsageError(`${name} has no option --${option}`)
  }
  return command
}

function readArgs(args: string[]) {
  try {
    return parse(args)
  } catch (e) {
    // Only the first sentence says what is wrong; the rest is advice about `parseArgs`.
    throw new UsageError(errorMessage(e).split(/\.\s/)[0])
  }
}

async function execute(args: string[], context: CommandContext): Promise<void> {
  const { values, positionals } = readArgs(args)
  if (values.help || (!positionals.length && !Object.keys(values).length)) {
    for (const line of helpLines()) context.out(line)
    return
  }

  const command = commandFrom(positionals, values)
  // With --json, the result is all there is to print.
  const say = (line: string) => {
    if (!values.json) context.out(printable(line))
  }
  const { data, lines } = await command.run(values, context, say)
  if (values.json) context.out(printableJson(data))
  else lines.forEach(say)
}

/** Runs one command and returns its exit code. */
export async function runCommand(args: string[], context: CommandContext): Promise<number> {
  try {
    await execute(args, context)
    return 0
  } catch (e) {
    const usage = e instanceof UsageError
    context.err(printable(errorMessage(e)))
    if (usage) context.err('Run "karaokej --help" for the commands and options.')
    return usage ? 2 : 1
  }
}
