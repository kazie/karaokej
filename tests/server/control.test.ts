import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { serveControl, type ControlMessage } from '../../server/control'
import { openDb, type Database } from '../../server/db/database'
import { Indexer, type ScanResult } from '../../server/indexer'
import { SongRepository } from '../../server/songs'
import { initialScan } from '../../src/shared/session'
import { kfnBytes, startCommand, tempLibrary, WEEK } from './helpers'

let dir: string
let dbPath: string
let socketPath: string
let db: Database
let lib: ReturnType<typeof tempLibrary>
let servers: { close(): void }[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'karaokej-ctl-'))
  dbPath = join(dir, 'karaokej.db')
  socketPath = `${dbPath}.sock`
  db = openDb(dbPath)
  lib = tempLibrary()
  servers = []
})

afterEach(() => {
  for (const server of servers) server.close()
  vi.restoreAllMocks()
  db.close()
  lib.cleanup()
  rmSync(dir, { recursive: true, force: true })
})

/** Listen, and wait until the command can use the socket. */
async function serve(indexer: Parameters<typeof serveControl>[1]) {
  const server = serveControl(socketPath, indexer)
  servers.push(server)
  await vi.waitFor(() => {
    const socket = statSync(socketPath)
    expect([socket.isSocket(), socket.mode & 0o777]).toEqual([true, 0o600])
  })
  return server
}

const realIndexer = () =>
  new Indexer({ db, songs: new SongRepository(db), root: lib.root, missingPeriod: WEEK })

const RESULT: ScanResult = {
  found: 2,
  added: 0,
  updated: 0,
  moved: 0,
  removed: 0,
  missing: 0,
  back: 0,
  unchanged: 2,
  kept: 0,
  unreadable: [],
}

/** An indexer whose scan ends when the test says so. Like the real one, it joins a running scan. */
function heldIndexer() {
  let running: { promise: Promise<ScanResult>; resolve: (result: ScanResult) => void } | null = null
  return {
    get status() {
      return { ...initialScan, running: running !== null }
    },
    scan() {
      if (!running) {
        let resolve!: (result: ScanResult) => void
        const promise = new Promise<ScanResult>((done) => (resolve = done))
        running = { promise, resolve }
      }
      return running.promise
    },
    finish(result = RESULT) {
      running!.resolve(result)
      running = null
    },
  }
}

const run = (...args: string[]) => startCommand({ dbPath }, ...args).done

/** A command that has been told that the scan started. */
async function waiting(...args: string[]) {
  const started = startCommand({ dbPath }, 'rescan', ...args)
  await vi.waitFor(() => expect(started.out).toHaveLength(1))
  return started
}

/** All that the server sends over one connection, until it closes it. */
async function messages(): Promise<ControlMessage[]> {
  const lines = (await text(createConnection(socketPath))).trimEnd().split('\n')
  return lines.map((line) => JSON.parse(line))
}

describe('rescan', () => {
  it('waits for a scan, prints what it did, and records it as manual', async () => {
    lib.write('Anime/one.kfn', kfnBytes('One'))
    lib.write('Jul/two.kfn', kfnBytes('Two'))
    await serve(realIndexer())

    expect(await run('rescan')).toEqual({
      code: 0,
      stderr: '',
      stdout:
        'Scanning…\nDone in under 1 s: 2 files, 2 added, 0 changed, 0 moved, 0 missing, 0 back, 0 removed.',
    })

    lib.move('Anime/one.kfn', 'Anime/O/one.kfn')
    lib.remove('Jul/two.kfn')
    lib.write('Jul/three.kfn', kfnBytes('Three'))
    lib.write('Jul/four.kfn', kfnBytes('Four'))
    expect((await run('rescan')).stdout.split('\n')[1]).toBe(
      'Done in under 1 s: 3 files, 2 added, 0 changed, 1 moved, 1 missing, 0 back, 0 removed.',
    )

    const { scans } = JSON.parse((await run('log', '--scans', '--json')).stdout)
    expect(scans.map((scan: { startedBy: string }) => scan.startedBy)).toEqual(['manual', 'manual'])
  })

  it('prints only the result with --json', async () => {
    lib.write('one.kfn', kfnBytes('One'))
    await serve(realIndexer())

    const { code, stdout, stderr } = await run('rescan', '--json')
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' })
    expect(JSON.parse(stdout)).toEqual({ ...RESULT, found: 1, added: 1, unchanged: 0 })
  })

  it('prints why a scan failed, and exits with 1', async () => {
    lib.write('one.kfn', kfnBytes('One'))
    const indexer = realIndexer()
    await indexer.scan()
    await serve(indexer)
    lib.remove('one.kfn')

    expect(await run('rescan')).toEqual({
      code: 1,
      stdout: 'Scanning…',
      stderr: `The scan failed: No .kfn files found in ${lib.root}; keeping the existing index. Is the library mounted?`,
    })
    expect(await run('rescan', '--json')).toMatchObject({ code: 1, stdout: '' })
  })

  it('says that a scan is already running, and waits for that one', async () => {
    const indexer = heldIndexer()
    await serve(indexer)
    const first = await waiting()
    const second = await waiting()
    indexer.finish({ ...RESULT, added: 1 })

    const done = 'Done in under 1 s: 2 files, 1 added, 0 changed, 0 moved, 0 missing, 0 back, 0 removed.'
    expect(await first.done).toEqual({ code: 0, stderr: '', stdout: `Scanning…\n${done}` })
    expect(await second.done).toEqual({
      code: 0,
      stderr: '',
      stdout: `A scan is already running. Waiting for it; files added after it started may need another one.\n${done}`,
    })
  })

  it('says how many songs were kept, and what could not be read', async () => {
    const indexer = heldIndexer()
    await serve(indexer)
    const rescan = await waiting()
    // Names come from other people's files.
    indexer.finish({ ...RESULT, kept: 12, unreadable: ['Anime', 'Jul/\u001b[2J.kfn'] })

    expect((await rescan.done).stdout.split('\n').slice(2)).toEqual([
      "Kept 12 songs that couldn't be reached. Couldn't read:",
      '  Anime',
      '  Jul/\ufffd[2J.kfn',
    ])
  })

  it('tells that the server stopped before the scan was done', async () => {
    const server = await serve(heldIndexer())
    const rescan = await waiting()
    server.close()

    expect(await rescan.done).toEqual({
      code: 1,
      stdout: 'Scanning…',
      stderr: 'The server stopped before the scan was done',
    })
    expect(existsSync(socketPath)).toBe(false)
  })

  it.each([
    ['there is no socket', () => {}],
    ['a killed server left its socket', () => writeFileSync(socketPath, '')],
  ])('says that the server is not running when %s', async (_name, prepare) => {
    prepare()
    expect(await run('rescan')).toEqual({
      code: 1,
      stdout: '',
      stderr: `Can't reach the server: nothing is listening on ${socketPath}. Is it running? If so, see its log.`,
    })
  })

  it('is listed in the help', async () => {
    expect((await run('--help')).stdout).toMatch(/^ {2}rescan +\S/m)
  })
})

describe('the socket', () => {
  it('answers a connection with one JSON object per line, and closes it', async () => {
    const indexer = heldIndexer()
    await serve(indexer)
    const all = messages()
    await vi.waitFor(() => expect(indexer.status.running).toBe(true))
    indexer.finish()

    expect(await all).toEqual([
      { type: 'started', joined: false },
      { type: 'done', result: RESULT },
    ])
  })

  it('goes on when the command is stopped during the scan', async () => {
    const indexer = heldIndexer()
    await serve(indexer)
    const client = createConnection(socketPath)
    await once(client, 'data')
    client.destroy()
    // Before the server has had a chance to see that the client is gone.
    indexer.finish()

    const next = await waiting()
    indexer.finish()
    expect((await next.done).code).toBe(0)
  })

  it('listens where a crashed server left its file', async () => {
    writeFileSync(socketPath, 'left behind')
    lib.write('one.kfn', kfnBytes('One'))
    await serve(realIndexer())

    expect((await run('rescan')).code).toBe(0)
  })

  it('warns about a path that is too long for a socket, and does not throw', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const tooLong = join(dir, 'x'.repeat(120))

    servers.push(serveControl(tooLong, heldIndexer()))

    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce())
    expect(warn.mock.calls[0]!.join(' ')).toContain(tooLong)
    expect(existsSync(tooLong)).toBe(false)

    // The command has the same trouble, and says so.
    dbPath = tooLong
    expect(await run('rescan')).toEqual({
      code: 1,
      stdout: '',
      stderr: `Can't connect to ${tooLong}.sock: EINVAL (is the path too long?)`,
    })
  })
})
