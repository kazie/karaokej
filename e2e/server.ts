/** Starts the built app (run `pnpm build` first) with the demo song as its whole library. */
import { join } from 'node:path'
import { makeDemoKfn } from '../src/demo/demoSong'
import { tempLibrary } from '../tests/server/helpers'

const library = tempLibrary()
process.on('exit', () => library.cleanup())
library.write('demo.kfn', makeDemoKfn())

process.env.KARAOKEJ_LIBRARY = library.root
process.env.KARAOKEJ_DB = join(library.root, 'karaokej.db')
// In case your own shell sets one.
delete process.env.KARAOKEJ_PASSWORD

// Not a literal path: type checking must work before the first build.
await import(new URL('../dist-server/index.mjs', import.meta.url).href)
