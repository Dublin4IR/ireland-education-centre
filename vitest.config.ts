import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { WORKERS } from './test/databases.global'

const TIMED = 'test/perf.*.test.{ts,tsx}' // these run after the rest, one at a time: beside others they miss their time limits

export default defineConfig({
  resolve: { alias: { '@payload-config': fileURLToPath(new URL('src/payload.config.ts', import.meta.url)) } },
  test: {
    globalSetup: ['test/databases.global.ts'],
    setupFiles: ['test/setup.ts'],
    server: { deps: { inline: ['payload-totp'] } }, // so test/http.ts can fake next/headers for it
    testTimeout: 60_000,
    hookTimeout: 60_000,
    projects: [
      { extends: true, test: { name: 'all', include: ['test/**/*.test.{ts,tsx}'], exclude: [TIMED], maxWorkers: WORKERS } },
      { extends: true, test: { name: 'timed', include: [TIMED], maxWorkers: 1, sequence: { groupOrder: 1 } } },
    ],
  },
})
