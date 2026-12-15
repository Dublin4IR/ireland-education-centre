import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@payload-config': fileURLToPath(new URL('src/payload.config.ts', import.meta.url)) } },
  test: {
    setupFiles: ['test/setup.ts'],
    fileParallelism: false, // the database tests share one database
    server: { deps: { inline: ['payload-totp'] } }, // so test/http.ts can fake next/headers for it
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
