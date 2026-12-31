/**
 * How the `karaokej` command asks the running server for a scan, over a Unix socket: a file that only programs
 * on the same machine can use. Both sides are here. Connecting is the request, so the client sends nothing.
 */

import { chmodSync, rmSync } from 'node:fs'
import { createConnection, createServer, type Socket } from 'node:net'
import { errorMessage } from '../src/shared/errors'
import type { Indexer, ScanResult } from './indexer'

/** What the server sends, one JSON object per line. Then it closes the connection. */
export type ControlMessage =
  /** `joined`: a scan was already running. */
  | { type: 'started'; joined: boolean }
  | { type: 'done'; result: ScanResult }
  | { type: 'failed'; error: string }

type Scanner = Pick<Indexer, 'scan' | 'status'>

/** Node only says "invalid argument" about a path that is too long for a socket. */
const hint = (e: NodeJS.ErrnoException) => (e.code === 'EINVAL' ? ' (is the path too long?)' : '')

function answer(socket: Socket, indexer: Scanner): void {
  // The command can be stopped at any time. The scan goes on, and there is nobody left to tell.
  socket.on('error', () => {})
  const line = (message: ControlMessage) => `${JSON.stringify(message)}\n`
  const joined = indexer.status.running
  const scan = indexer.scan('manual')
  socket.write(line({ type: 'started', joined }))
  scan.then(
    (result) => socket.end(line({ type: 'done', result })),
    (e: unknown) => socket.end(line({ type: 'failed', error: errorMessage(e) })),
  )
}

/** Listen for the command. Never throws and never stops the server; problems are logged. */
export function serveControl(path: string, indexer: Scanner): { close(): void } {
  const clients = new Set<Socket>()
  const server = createServer((socket) => {
    clients.add(socket)
    socket.on('close', () => clients.delete(socket))
    answer(socket, indexer)
  })
  const close = () => {
    // This also removes the file of the socket.
    server.close()
    for (const socket of clients) socket.destroy()
  }
  const giveUp = (e: unknown) => {
    const why = e as NodeJS.ErrnoException
    console.warn(`The rescan command won't work${hint(why)}:`, errorMessage(e))
    close()
  }
  server.on('error', giveUp)
  try {
    // A server that crashed or was killed leaves its file behind, and it can't be listened on.
    rmSync(path, { force: true })
    server.listen(path, () => {
      try {
        chmodSync(path, 0o600)
      } catch (e) {
        giveUp(e)
      }
    })
  } catch (e) {
    giveUp(e)
  }
  return { close }
}

/** Ask the running server for a scan. Rejects with a message that says what happened. */
export function requestScan(path: string, onStarted: (joined: boolean) => void): Promise<ScanResult> {
  return new Promise((resolve, reject) => {
    let received = ''
    createConnection(path)
      .setEncoding('utf8')
      .on('data', (chunk) => {
        const lines = (received + chunk).split('\n')
        // The rest of the last line may still be on its way.
        received = lines.pop()!
        for (const line of lines) {
          const message = JSON.parse(line) as ControlMessage
          if (message.type === 'started') onStarted(message.joined)
          else if (message.type === 'done') resolve(message.result)
          else reject(new Error(`The scan failed: ${message.error}`))
        }
      })
      .on('error', (e: NodeJS.ErrnoException) => {
        // Once connected, it is the close below that says what happened.
        if (e.syscall !== 'connect') return
        // No file, or one that a killed server left behind.
        if (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') {
          reject(
            new Error(
              `Can't reach the server: nothing is listening on ${path}. Is it running? If so, see its log.`,
            ),
          )
        } else reject(new Error(`Can't connect to ${path}: ${e.code}${hint(e)}`))
      })
      // Settles nothing if the scan's outcome has arrived already.
      .on('close', () => reject(new Error('The server stopped before the scan was done')))
  })
}
