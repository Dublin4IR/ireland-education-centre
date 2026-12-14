import { postgresAdapter } from '@payloadcms/db-postgres'
import path from 'path'
import { buildConfig } from 'payload'
import { payloadTotp } from 'payload-totp'
import { fileURLToPath } from 'url'
import { denyAll } from './access'
import { Users } from './collections/Users'

const dirname = path.dirname(fileURLToPath(import.meta.url))

const env = (name: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set (see .env.example)`)
  return value
}

const config = buildConfig({
  admin: { user: 'users', importMap: { baseDir: dirname } },
  collections: [Users],
  secret: env('PAYLOAD_SECRET'),
  telemetry: false,
  typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
  db: postgresAdapter({
    idType: 'uuid', // D-143
    push: false, // schema changes only through migrations
    migrationDir: path.resolve(dirname, 'migrations'),
    pool: { connectionString: env('DATABASE_URL') },
  }),
  plugins: [
    payloadTotp({ collection: 'users', forceSetup: true, totp: { issuer: 'IEC' } }), // must stay last (G13)
  ],
})

// G14: Payload's own migrations collection lets any signed-in user write to it, even before 2-step
// (found by test/security.g14.test.ts). Only `payload migrate` needs it, and that runs with access off.
export default config.then((c) => {
  const migrations = c.collections.find((col) => col.slug === 'payload-migrations')
  if (!migrations) throw new Error('payload-migrations collection not found')
  migrations.access = { ...migrations.access, create: denyAll, read: denyAll, update: denyAll, delete: denyAll, unlock: denyAll }
  return c
})
