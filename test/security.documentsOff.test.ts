import fs from 'node:fs'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

// Fail closed (M8 brief): with no S3 settings, uploads are off, the page says so, every step refuses, and nothing is written
// to the disk, the database or any storage. test/setup.ts set the fake S3; it is cleared before anything from src loads.
vi.hoisted(() => {
  for (const key of Object.keys(process.env)) if (key.startsWith('DOCS_S3_')) delete process.env[key]
})
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))

const { documentsOn } = await import('../src/documents/storage')
const { htmlOf, studentBrowser } = await import('./accountPages.helpers')
const { offering, staffBrowser } = await import('./applications.helpers')
const { PDF, randomName, raw } = await import('./documents.helpers')
const { images, imageRequests } = await import('./fakeImages')
const { seen } = await import('./fakeS3')
const { payloadInstance } = await import('./helpers')
const { text } = await import('../src/app/(frontend)/account/_lib/text')

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows

it('uploads are off: the page says so, and the link, the create, the delete and the file route refuse', async () => {
  expect(documentsOn).toBe(false)
  seen.length = 0
  const s = await studentBrowser(payload)
  const application = (await s.post('/applications/start', { offering: await offering(payload) })).id
  const html = await htmlOf(s, '/account/documents')
  expect(html).toContain(text.documents.off)
  expect(html).not.toMatch(/type="file"|name="docType"/)

  const adviser = await staffBrowser(payload, 'adviser')
  const json = { 'content-type': 'application/json' }
  for (const who of [s, adviser]) {
    const link = { collectionSlug: 'student-documents', filename: randomName(), mimeType: 'application/pdf', filesize: PDF.length }
    expect((await raw(who, 'POST', '/storage-s3-generate-signed-url', JSON.stringify(link), json)).status).toBe(503)
    // Through the server, as a file or as a receipt: refused before anything is read or stored.
    const sent = new FormData()
    sent.append('file', new Blob([new Uint8Array(PDF)], { type: 'application/pdf' }), 'a.pdf')
    sent.append('_payload', JSON.stringify({ application, docType: 'cv' }))
    expect((await raw(who, 'POST', '/student-documents', sent)).status, 'multipart').toBe(503)
    const receipt = new FormData()
    receipt.append('file', JSON.stringify({ filename: randomName(), mimeType: 'application/pdf', size: PDF.length, clientUploadContext: { key: 'x' } }))
    receipt.append('_payload', JSON.stringify({ application, docType: 'cv' }))
    expect((await raw(who, 'POST', '/student-documents', receipt)).status, 'receipt').toBe(503)
    expect((await raw(who, 'POST', `/student-documents/${crypto.randomUUID()}/delete`, '{}', json)).status).toBe(503)
  }
  const { errors } = await adviser.graphql(`mutation { createStudentDocument(data: { application: "${application}", docType: cv, scanStatus: clean }) { id } }`)
  expect(JSON.stringify(errors)).toMatch(/switched off|not allowed|Forbidden/i)
  await expect(payload.create({ collection: 'student-documents', overrideAccess: false, user: { ...adviser, collection: 'users', role: 'adviser', _strategy: 'totp' } as never, data: { application, docType: 'cv' } as never })).rejects.toThrow()

  // A row made by hand (as if left from before) is still never served from the disk.
  const filename = randomName()
  await q(`INSERT INTO student_documents (application_id, student_id, doc_type, scan_status, filename, mime_type, filesize, uploaded_by_account_id) VALUES ($1, $2, 'cv', 'clean', $3, 'application/pdf', 10, $2)`, [application, s.id, filename])
  for (const who of [s, adviser]) expect((await raw(who, 'GET', `/student-documents/file/${filename}`)).status).toBe(404)

  expect(await q(`SELECT 1 FROM student_documents WHERE student_id = $1 AND filename <> $2`, [s.id, filename])).toEqual([])
  expect(await q(`SELECT 1 FROM document_access_log WHERE student_id = $1`, [s.id])).toEqual([])
  expect(seen).toEqual([]) // no storage was asked
  expect([imageRequests, [...images.keys()]]).toEqual([[], []]) // nor the bucket of public images, which is set up here
  for (const dir of [process.env.MEDIA_DIR!, path.resolve('student-documents'), path.resolve('public/student-documents')]) expect(fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.pdf')) : [], dir).toEqual([])
})
