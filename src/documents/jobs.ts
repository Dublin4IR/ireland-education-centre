import { DeleteObjectCommand, GetObjectCommand, GetObjectTaggingCommand, ListObjectsV2Command } from '@aws-sdk/client-s3'
import { sql } from '@payloadcms/db-postgres'
import type { Payload, TaskConfig } from 'payload'
import { logCleanUp } from '../jobs/cleanUp'
import { documentsOn, keyOf, MAX_BYTES, PREFIX, s3, settings, type FileKey } from './storage'

// Doc 06 section 5 and C11. Both do nothing while uploads are off.

const BATCH = 100
const LATE_MINUTES = 30 // doc 06 4.2: no tag after this long tells someone
const ORPHAN_HOURS = 24 // doc 07 7.1: the browser uploads before the row exists

type Pending = FileKey & { id: string; filesize: string; late: boolean }
type Result = 'clean' | 'infected' | 'rejected' | null

const isMissing = (err: unknown) => (err as { name?: string }).name === 'NoSuchKey' || (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404

// What GuardDuty said, then, if clean, what the first bytes and the real size say. Null: no answer yet.
const check = async (row: Pending): Promise<Result> => {
  const Bucket = settings!.bucket
  const Key = keyOf(row)
  let tag: string | undefined
  try {
    const { TagSet } = await s3().send(new GetObjectTaggingCommand({ Bucket, Key }))
    tag = TagSet?.find((t) => t.Key === 'GuardDutyMalwareScanStatus')?.Value
  } catch (err) {
    if (isMissing(err)) return 'rejected' // nothing arrived, or it is gone: the student uploads it again
    throw err
  }
  if (tag !== 'NO_THREATS_FOUND') return verdict(tag)
  // Only now may anyone read it. The browser said PDF and gave a size; the file itself decides (T1-28).
  const object = await s3().send(new GetObjectCommand({ Bucket, Key, Range: 'bytes=0-4' }))
  const start = Buffer.from((await object.Body?.transformToByteArray()) ?? [])
  return verdict(tag, { start, size: Number(object.ContentRange?.split('/')[1] ?? object.ContentLength), declared: Number(row.filesize) })
}

// GuardDuty's tag, then the first bytes and the real size of a file it passed. Null: no answer yet.
export const verdict = (tag: string | undefined, file?: { start: Buffer; size: number; declared: number }): Result => {
  if (!tag) return null
  if (tag === 'THREATS_FOUND') return 'infected'
  if (tag !== 'NO_THREATS_FOUND' || !file) return 'rejected' // UNSUPPORTED (a password on the PDF), FAILED, ACCESS_DENIED
  return file.start.toString('latin1') === '%PDF-' && file.size <= MAX_BYTES && file.size === file.declared ? 'clean' : 'rejected'
}

export const checkScans = async (payload: Payload) => {
  if (!documentsOn) return { checked: 0, late: 0 }
  const db = payload.db.drizzle
  const { rows } = await db.execute<Pending>(sql`
    SELECT id, prefix, _objectkey, filename, filesize, created_at < now() - make_interval(mins => ${LATE_MINUTES}) AS late
    FROM student_documents WHERE scan_status = 'pending' ORDER BY created_at LIMIT ${BATCH}`)
  let late = 0
  for (const row of rows) {
    const result = await check(row)
    if (!result) {
      late += row.late ? 1 : 0
      continue
    }
    // A file that failed is removed at once; the row stays, so the student sees "please upload again".
    if (result !== 'clean') await s3().send(new DeleteObjectCommand({ Bucket: settings!.bucket, Key: keyOf(row) }))
    await db.execute(sql`UPDATE student_documents SET scan_status = ${result}, scanned_at = now(), updated_at = now() WHERE id = ${row.id} AND scan_status = 'pending'`)
  }
  return { checked: rows.length, late }
}

// Every 2 minutes. Fails, so the schedule shows it, while a file waits for its scan longer than it should.
export const scanCheck: TaskConfig<'scan-check'> = {
  slug: 'scan-check',
  retries: 0, // the next run is 2 minutes away
  handler: async ({ req: { payload } }) => {
    const { late } = await checkScans(payload)
    if (late) throw new Error(`${late} student file(s) have had no virus scan answer for over ${LATE_MINUTES} minutes`)
    return { output: {} }
  },
}

// Nightly. Objects under the documents folder older than a day with no row: a create that was refused after the browser
// uploaded, or a delete whose S3 call failed (doc 07 7.1). Matched on the whole key, so a row always keeps its file.
export const removeOrphans = async (payload: Payload) => {
  if (!documentsOn) return 0
  const Bucket = settings!.bucket
  const before = Date.now() - ORPHAN_HOURS * 3600_000
  let removed = 0
  let ContinuationToken: string | undefined
  do {
    const page = await s3().send(new ListObjectsV2Command({ Bucket, Prefix: `${PREFIX}/`, ContinuationToken }))
    const old = (page.Contents ?? []).filter((o) => o.Key && o.LastModified && o.LastModified.getTime() < before).map((o) => o.Key!)
    if (old.length) {
      const names = old.map((k) => k.split('/').at(-1)!)
      const { rows } = await payload.db.drizzle.execute<FileKey>(sql`SELECT prefix, _objectkey, filename FROM student_documents WHERE filename IN ${names}`)
      const kept = new Set(rows.map(keyOf))
      for (const Key of old.filter((k) => !kept.has(k))) {
        await s3().send(new DeleteObjectCommand({ Bucket, Key }))
        removed++
      }
    }
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined
  } while (ContinuationToken)
  return removed
}

export const orphanFiles: TaskConfig<'orphan-files'> = {
  slug: 'orphan-files',
  retries: 2,
  handler: async ({ req: { payload } }) => {
    logCleanUp(payload, 'orphan-files', { files: await removeOrphans(payload) })
    return { output: {} }
  },
}
