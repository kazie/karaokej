#!/usr/bin/env node
/** The `karaokej` command, for whoever runs the server. Don't import `./index`: that starts a second server. */

import { runCommand } from './commands'
import { dbPathFrom, missingPeriodFrom } from './config'

// `karaokej log | head` closes the pipe early, which is no failure.
process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code !== 'EPIPE') throw e
})

const zone = Temporal.Now.timeZoneId()
process.exitCode = await runCommand(process.argv.slice(2), {
  dbPath: dbPathFrom(process.env),
  // Read only by the command that needs it: a bad value shouldn't stop the others.
  get missingPeriod() {
    return missingPeriodFrom(process.env)
  },
  now: Temporal.Now.instant(),
  // An empty `TZ` gives a zone that no date can be worked out in.
  timeZone: zone === 'Etc/Unknown' ? 'UTC' : zone,
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
})
