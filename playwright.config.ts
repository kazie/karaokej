import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

const HOST = '127.0.0.1'
const PORT = '3100'
const baseURL = `http://${HOST}:${PORT}`
// The test server's library, which it creates, and removes when it stops. Test workers read the config too,
// and get the same path from the environment. Never one from your shell: that folder would be removed.
if (process.env.TEST_WORKER_INDEX === undefined) {
  process.env.E2E_LIBRARY = join(tmpdir(), `karaokej-e2e-${process.pid}`)
}

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  use: { baseURL, trace: 'retain-on-failure' },
  webServer: {
    command: 'node --import tsx e2e/server.ts',
    url: `${baseURL}/api/health`,
    env: { HOST, PORT },
    // The default is SIGKILL, which would leave the temporary library behind.
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
})
