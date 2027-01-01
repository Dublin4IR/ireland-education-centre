import { DeleteObjectCommand, GetObjectCommand, GetObjectTaggingCommand, ListObjectsV2Command } from '@aws-sdk/client-s3'
import { sql } from '@payloadcms/db-postgres'
import type { Payload, TaskConfig } from 'payload'
import { logCleanUp } from '../jobs/cleanUp'
import { documentsOn, keyOf, MAX_BYTES, PREFIX, s3, settings, type FileKey } from './storage'

// Doc 06 section 5 and C11. Both do nothing while uploads are off.

const BATCH = 100
const LATE_MINUTES = 30 // doc 06 4.2: no tag after this long tells someone
const NO_ANSWER_HOURS = 24 // no tag after this long: refused, so the student uploads it again
const RUN_MS = 60_000 // after this no new file is started, so that a run ends before the next one
const ANSWER_MS = 20_000 // for everything about one file, also an answer that starts and never ends
const ORPHAN_HOURS = 24 // doc 07 7.1: the browser uploads before the row exists

type Pending = FileKey & { id: string; filesize: string; late: boolean; all_late: number; expired: boolean }
type Result = 'clean' | 'infected' | 'rejected' | null

const isMissing = (err: unknown) => (err as { name?: string }).name === 'NoSuchKey' || (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404

// What GuardDuty said, then, if clean, what the first bytes and the real size say. Null: no answer yet.
const check = async (row: Pending, abortSignal: AbortSignal): Promise<Result> => {
  const Bucket = settings!.bucket
  const Key = keyOf(row)
  let tag: string | undefined
  try {
    const { TagSet } = await s3().send(new GetObjectTaggingCommand({ Bucket, Key }), { abortSignal })
    tag = TagSet?.find((t) => t.Key === 'GuardDutyMalwareScanStatus')?.Value
  } catch (err) {
    if (isMissing(err)) return 'rejected' // nothing arrived, or it is gone: the student uploads it again
    throw err
  }
  if (tag !== 'NO_THREATS_FOUND') return verdict(tag)
  // Only now may anyone read it. The browser said PDF and gave a size; the file itself decides (T1-28).
  const object = await s3().send(new GetObjectCommand({ Bucket, Key, Range: 'bytes=0-4' }), { abortSignal })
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
  const failed: string[] = [] // the kind of each storage error, never its text, which holds the bucket and the key
  if (!documentsOn) return { checked: 0, late: 0, failed }
  const db = payload.db.drizzle
  // New files first, so late ones never hold them up. Within each group by chance, so the same 100 never hold up the rest.
  const { rows } = await db.execute<Pending>(sql`
    SELECT id, prefix, _objectkey, filename, filesize, created_at < now() - make_interval(mins => ${LATE_MINUTES}) AS late,
      count(*) FILTER (WHERE created_at < now() - make_interval(mins => ${LATE_MINUTES})) OVER ()::int AS all_late,
      created_at < now() - make_interval(hours => ${NO_ANSWER_HOURS}) AS expired
    FROM student_documents WHERE scan_status = 'pending' ORDER BY late, random() LIMIT ${BATCH}`)
  let late = rows[0]?.all_late ?? 0 // also those this run does not reach
  const from = Date.now()
  for (const row of rows) {
    if (Date.now() - from > RUN_MS) break
    const limit = AbortSignal.timeout(ANSWER_MS)
    let result: Result
    try {
      result = (await check(row, limit)) ?? (row.expired ? 'rejected' : null)
      // A file that failed is removed at once; the row stays, so the student sees "please upload again".
      if (result && result !== 'clean') await s3().send(new DeleteObjectCommand({ Bucket: settings!.bucket, Key: keyOf(row) }), { abortSignal: limit })
    } catch (err) {
      failed.push((err as Error).name) // not "no answer": it stays pending at any age, and the next run tries again
      // Each of the 100 files would wait as long. The order is by chance, so the next run starts with another one.
      if (limit.aborted) break
      continue
    }
    if (!result) continue
    await db.execute(sql`UPDATE student_documents SET scan_status = ${result}, scanned_at = now(), updated_at = now() WHERE id = ${row.id} AND scan_status = 'pending'`)
    if (row.late) late--
  }
  return { checked: rows.length, late, failed }
}

// Every 2 minutes. Fails, so the schedule shows it, while a file waits for its scan longer than it should or storage gave an error.
export const scanCheck: TaskConfig<'scan-check'> = {
  slug: 'scan-check',
  retries: 0, // the next run is 2 minutes away
  handler: async ({ req: { payload } }) => {
    const { late, failed } = await checkScans(payload)
    const wrong = [
      late && `${late} student file(s) have waited over ${LATE_MINUTES} minutes for their virus scan`,
      failed.length && `${failed.length} could not be checked or deleted in storage (${[...new Set(failed)].join(', ')})`,
    ].filter(Boolean)
    if (wrong.length) throw new Error(wrong.join('; '))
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
    const page = await s3().send(new ListObjectsV2Command({ Bucket, Prefix: `${PREFIX}/`, ContinuationToken }), { abortSignal: AbortSignal.timeout(ANSWER_MS) })
    const old = (page.Contents ?? []).filter((o) => o.Key && o.LastModified && o.LastModified.getTime() < before).map((o) => o.Key!)
    if (old.length) {
      const names = old.map((k) => k.split('/').at(-1)!)
      const { rows } = await payload.db.drizzle.execute<FileKey>(sql`SELECT prefix, _objectkey, filename FROM student_documents WHERE filename IN ${names}`)
      const kept = new Set(rows.map(keyOf))
      for (const Key of old.filter((k) => !kept.has(k))) {
        await s3().send(new DeleteObjectCommand({ Bucket, Key }), { abortSignal: AbortSignal.timeout(ANSWER_MS) })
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
