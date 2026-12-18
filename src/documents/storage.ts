import { DeleteObjectCommand, S3Client, type S3ClientConfig } from '@aws-sdk/client-s3'
import { s3Storage } from '@payloadcms/storage-s3'
import type { Payload } from 'payload'

// Student documents live in a private AWS S3 bucket in Ireland, scanned by GuardDuty (doc 06 C11). Until the owner sets
// one up (D-136), these settings are missing and uploads are off: no upload link, no create, no file served, and nothing
// is ever written to local disk or to the database's storage. All four must be set; a partial set counts as off.
// DOCS_S3_ENDPOINT is for tests and local trials against a fake (test/fakeS3.ts) and is refused unless it is loopback.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
export const readSettings = (env: Record<string, string | undefined> = process.env) => {
  const { DOCS_S3_BUCKET: bucket, DOCS_S3_REGION: region, DOCS_S3_ACCESS_KEY_ID: accessKeyId, DOCS_S3_SECRET_ACCESS_KEY: secretAccessKey, DOCS_S3_ENDPOINT: endpoint } = env
  if (!bucket || !region || !accessKeyId || !secretAccessKey) return null
  if (endpoint && (!URL.canParse(endpoint) || !LOOPBACK.has(new URL(endpoint).hostname))) return null
  const config: S3ClientConfig = {
    region,
    credentials: { accessKeyId, secretAccessKey }, // never the machine's own AWS login (D-136: IEC has its own role)
    // Otherwise the SDK signs a checksum of an empty body into the browser's upload link, and S3 refuses the file.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
  }
  return { bucket, config }
}
export const settings = readSettings()
export const documentsOn = settings !== null

export const PREFIX = 'docs'
export { MAX_BYTES } from './limits'
export const LINK_SECONDS = 300 // T1-29: a five-minute link

// Always registered, so the table has the same columns with or without a bucket; `enabled` decides whether it does anything.
export const documentStorage = s3Storage({
  enabled: documentsOn,
  alwaysInsertFields: true,
  bucket: settings?.bucket ?? 'off',
  config: settings?.config ?? {},
  clientCacheKey: `iec-docs:${settings?.bucket}:${settings?.config.endpoint}`,
  clientUploads: true, // the browser sends the file to S3 itself: Vercel takes 4.5 MB at most (T1-28)
  collections: { 'student-documents': { prefix: PREFIX, signedDownloads: { expiresIn: LINK_SECONDS } } },
})

let client: S3Client | undefined
export const s3 = () => {
  if (!settings) throw new Error('Student document storage is not set up')
  return (client ??= new S3Client(settings.config))
}

export type FileKey = { prefix: string | null; _objectkey: string | null; filename: string | null }
export const keyOf = ({ prefix, _objectkey, filename }: FileKey) => [prefix, _objectkey, filename].filter(Boolean).join('/')

// After the rows are gone and committed. A file that fails to go is found again by the nightly orphan job, which is the retry.
export const removeFiles = async (payload: Payload, keys: FileKey[]) => {
  if (!settings) return
  for (const k of keys) {
    await s3()
      .send(new DeleteObjectCommand({ Bucket: settings.bucket, Key: keyOf(k) }))
      .catch((err: Error) => payload.logger.error({ msg: 'documents: a file was not deleted; the orphan job retries', kind: err.name }))
  }
}
