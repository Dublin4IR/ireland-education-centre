import type { S3ClientConfig } from '@aws-sdk/client-s3'
import { s3Storage } from '@payloadcms/storage-s3'
import { randomBytes } from 'node:crypto'

// Public images live in a private Supabase Storage bucket, reached through its S3 door (D-133): Vercel throws its own disk
// away. Visitors get them from our address only, never from Supabase's. The keys open every bucket of the project, so
// they stay on the server. Apart from the student documents, which have a bucket and settings of their own (src/documents).
type Env = Record<string, string | undefined>
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const allowed = (endpoint: string) => {
  if (!URL.canParse(endpoint)) return false
  const { protocol, hostname } = new URL(endpoint)
  return protocol === 'https:' || (protocol === 'http:' && LOOPBACK.has(hostname)) // plain http is for the fake in the tests
}

const agent = { keepAlive: true, maxSockets: 100 }

// All five, or none.
export const readImageSettings = (env: Env = process.env) => {
  const { MEDIA_S3_BUCKET: bucket, MEDIA_S3_REGION: region, MEDIA_S3_ENDPOINT: endpoint, MEDIA_S3_ACCESS_KEY_ID: accessKeyId, MEDIA_S3_SECRET_ACCESS_KEY: secretAccessKey } = env
  if (!bucket || !region || !endpoint || !accessKeyId || !secretAccessKey || !allowed(endpoint)) return null
  const config: S3ClientConfig = {
    region,
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true, // Supabase has no address per bucket
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    // An upload holds a database transaction open while it waits, so a storage that never answers must not hold it for good.
    // Without `throwOnRequestTimeout` the client only warns. This replaces the plugin's own handler, so its agents are repeated.
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 3_000, requestTimeout: 10_000, throwOnRequestTimeout: true, httpAgent: agent, httpsAgent: agent },
  }
  return { bucket, config }
}

// `off` refuses uploads: on Vercel, or half set up, the disk would lose the file without a word. `disk` is a laptop.
export const imageMode = (env: Env = process.env): 'bucket' | 'off' | 'disk' => {
  if (readImageSettings(env)) return 'bucket'
  return env.VERCEL || Object.entries(env).some(([key, value]) => key.startsWith('MEDIA_S3_') && value) ? 'off' : 'disk'
}

// Supabase refuses a key with an accent, and an address with `%`, `#` or `?` in it opens something else.
export const safeName = (name: string) => {
  const plain = name.normalize('NFD').replace(/\p{M}/gu, '')
  const [, base, ext] = /^(.*?)(\.[A-Za-z0-9]{1,10})?$/s.exec(plain)!
  const safe = base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '')
  return (safe || 'image').slice(0, 100 - (ext ?? '').length) + (ext ?? '')
}
// Never the same twice, so a cache that still holds a replaced or deleted image cannot show it under a new one's address.
export const storedName = (name: string) => safeName(name).replace(/(\.[A-Za-z0-9]{1,10})?$/, (ext) => `-${randomBytes(4).toString('hex')}${ext}`)

const settings = readImageSettings()
// Always registered, so the table has the same columns with or without a bucket.
export const imageStorage = s3Storage({
  enabled: settings !== null,
  alwaysInsertFields: true,
  bucket: settings?.bucket ?? 'off',
  config: settings?.config ?? {},
  clientCacheKey: `iec-images:${settings?.bucket}:${settings?.config.endpoint}`,
  collections: { media: true },
})
