import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { checkScans } from '../src/documents/jobs'
import { applicant } from './applications.helpers'
import { upload } from './documents.helpers'
import { payloadInstance } from './helpers'
import { copies, cost, watch } from './route.helpers'

// C3 of fix round 1: choosing the 100 files of a run reads the waiting ones through their own index, never all documents.
let payload: Payload
let student: string
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  const s = await applicant(payload)
  student = s.id
  const { id } = await upload(s, await s.start())
  const more = { filename: `gen_random_uuid() || '.pdf'`, _objectkey: 'gen_random_uuid()' }
  await copies(payload, 'student_documents', id, 10_000, { ...more, scan_status: `'clean'`, created_at: `now() - n * interval '1 hour'` })
  await copies(payload, 'student_documents', id, 300, { ...more, created_at: `now() - n * interval '1 minute'` })
  await payload.db.pool.query('VACUUM ANALYZE student_documents')
})
afterAll(async () => {
  await payload.db.pool.query('DELETE FROM document_access_log WHERE student_id = $1', [student])
  await payload.db.pool.query('DELETE FROM student_documents WHERE student_id = $1', [student])
  await payload.db.pool.query('VACUUM (FULL, ANALYZE) student_documents')
  await payload.destroy()
})

it('C3 choosing the files among 10,000 documents: one read, at most 60 pages, no full scan', async () => {
  const { queries } = await watch(payload, () => checkScans(payload).catch(() => undefined))
  const got = await cost(payload, queries.filter((q) => /student_documents/.test(q.text)))
  expect(got.queries, JSON.stringify(got)).toHaveLength(1)
  expect(got.scans, JSON.stringify(got)).toEqual([])
  expect(got.pages, JSON.stringify(got)).toBeLessThanOrEqual(60)
})
