/** Starts the built app (run `pnpm build` first) with a few demo songs as its whole library, one of which browsers can't play. */
import { join } from 'node:path'
import { makeDemoKfn, makeDuetDemoKfn, makeFlyingDemoKfn } from '../src/demo/demoSong'
import { AVI, kfnBytes, tempLibrary } from '../tests/server/helpers'

// The folder comes from the config, so that tests can change the files.
const library = tempLibrary(process.env.E2E_LIBRARY)
process.on('exit', () => library.cleanup())
library.write('demo.kfn', makeDemoKfn())
library.write('duet.kfn', makeDuetDemoKfn())
library.write('flying.kfn', makeFlyingDemoKfn())
library.write('old.kfn', kfnBytes('Old Format Demo', '', '', AVI))
// One test damages and repairs this one. Only its title matters here.
library.write('repair.kfn', kfnBytes('Repair Demo'))

process.env.KARAOKEJ_LIBRARY = library.root
process.env.KARAOKEJ_DB = join(library.root, 'karaokej.db')
// In case your own shell sets one.
delete process.env.KARAOKEJ_PASSWORD

// Not a literal path: type checking must work before the first build.
await import(new URL('../dist-server/index.mjs', import.meta.url).href)
