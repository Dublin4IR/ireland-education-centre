import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { s3Storage } from '@payloadcms/storage-s3'
import { APIError, type Payload } from 'payload'
import { readSettings } from './settings'

export { readSettings }
export const settings = readSettings() // what each setting means: settings.ts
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

// For one file that somebody is waiting for: before its row goes for good, so that a file still in the storage stays in the list.
// With a limit, because the row is locked meanwhile. Twice is fine: S3 answers the same for a file that is gone.
export const removeNow = async (payload: Payload, key: FileKey) => {
  try {
    await s3().send(new DeleteObjectCommand({ Bucket: settings!.bucket, Key: keyOf(key) }), { abortSignal: AbortSignal.timeout(10_000) })
  } catch (err) {
    payload.logger.error({ msg: 'documents: a file was not deleted; its row stays', kind: (err as Error).name })
    throw new APIError('The file was not deleted, because the storage did not confirm it. It is still in the list. Please try again in a few minutes.', 503)
  }
}

// After the rows are gone and committed. A file that fails to go is found again by the nightly orphan job, which is the retry.
export const removeFiles = async (payload: Payload, keys: FileKey[]) => {
  if (!settings) return
  for (const k of keys) {
    await s3()
      .send(new DeleteObjectCommand({ Bucket: settings.bucket, Key: keyOf(k) }))
      .catch((err: Error) => payload.logger.error({ msg: 'documents: a file was not deleted; the orphan job retries', kind: err.name }))
  }
}
