/** Starts the built app (run `pnpm build` first) with the demo song as its whole library. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeDemoKfn } from '../src/demo/demoSong'

const dir = mkdtempSync(join(tmpdir(), 'karaokej-e2e-'))
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))

const library = join(dir, 'library')
mkdirSync(library)
writeFileSync(join(library, 'demo.kfn'), makeDemoKfn())

process.env.KARAOKEJ_LIBRARY = library
process.env.KARAOKEJ_DB = join(dir, 'karaokej.db')
// In case your own shell sets one.
delete process.env.KARAOKEJ_PASSWORD

// Not a literal path: type checking must work before the first build.
await import(new URL('../dist-server/index.mjs', import.meta.url).href)
