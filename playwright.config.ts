import { defineConfig } from '@playwright/test'

const HOST = '127.0.0.1'
const PORT = '3100'
const baseURL = `http://${HOST}:${PORT}`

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
