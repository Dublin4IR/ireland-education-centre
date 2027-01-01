import { S3Client } from '@aws-sdk/client-s3'
import type { Payload } from 'payload'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkScans, removeOrphans } from '../src/documents/jobs'
import { s3, settings } from '../src/documents/storage'
import { applicant } from './applications.helpers'
import { PDF, upload } from './documents.helpers'
import { payloadInstance } from './helpers'
import { copies } from './route.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// The attacks of fix round 6 on the scan job: a storage that starts an answer and does not end it, or is slow every time.
let payload: Payload
let first: string
let student: Awaited<ReturnType<typeof applicant>>
let server: Server
let bytes: (res: ServerResponse) => void // how it answers the question for the first bytes
let tags: (res: ServerResponse) => void
let list: (res: ServerResponse) => void
let remove: (res: ServerResponse) => void
let asked: string[] = []
const TAGS = '<Tagging><TagSet><Tag><Key>GuardDutyMalwareScanStatus</Key><Value>NO_THREATS_FOUND</Value></Tag></TagSet></Tagging>'
const LIST = `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>x/${crypto.randomUUID()}.pdf</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified></Contents></ListBucketResult>`
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  student = await applicant(payload)
  first = (await upload(student, await student.start(), 'cv')).id
  server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`)
    if (req.method === 'DELETE') return remove(res)
    if (req.url!.includes('list-type')) return list(res)
    if (req.url!.includes('tagging')) return tags(res)
    bytes(res)
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
})
afterAll(async () => {
  server.closeAllConnections()
  server.close()
  await q('DELETE FROM document_access_log WHERE student_id = $1', [student.id])
  await q('DELETE FROM student_documents WHERE student_id = $1', [student.id])
  await payload.destroy()
})
beforeEach(async () => {
  asked = []
  await q(`UPDATE student_documents SET scan_status = 'rejected' WHERE scan_status = 'pending'`)
  tags = (res) => void res.writeHead(200, { 'content-type': 'application/xml' }).end(TAGS)
  bytes = (res) => void res.writeHead(206, { 'content-length': 5, 'content-range': `bytes 0-4/${PDF.length}` }).end('%PDF-')
  list = (res) => void res.writeHead(200, { 'content-type': 'application/xml' }).end(LIST)
  remove = (res) => void res.writeHead(204).end()
  // The site's own settings, with the address of this storage.
  const here = new S3Client({ ...settings!.config, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
  vi.spyOn(s3(), 'send').mockImplementation(((...call: [never]) => here.send(...call)) as never)
})
afterEach(() => void (vi.restoreAllMocks(), vi.useRealTimers()))

const waits = (count: number) => copies(payload, 'student_documents', first, count, { scan_status: `'pending'`, scanned_at: 'NULL', filename: `gen_random_uuid() || '.pdf'`, _objectkey: 'gen_random_uuid()', created_at: `now() - interval '1 minute'` })
const states = async (ids: string[]) => (await q('SELECT scan_status FROM student_documents WHERE id = ANY($1)', [ids])).map((r) => r.scan_status)

it('control: an ordinary answer makes the file clean', async () => {
  const ids = await waits(1)
  await checkScans(payload)
  expect(await states(ids)).toEqual(['clean'])
})

// Every limit is made 20 times shorter here, and so is the time it gets: 25 seconds are 1.25.
describe('a storage that answers half and then is silent', () => {
  const half = (res: ServerResponse, text: string) => void res.writeHead(200, { 'content-type': 'application/xml', 'content-length': 500 }).write(text)
  it.each([
    ['the first bytes', checkScans, () => void (bytes = (res) => void res.writeHead(206, { 'content-length': 5, 'content-range': `bytes 0-4/${PDF.length}` }).write('%P'))],
    ['the tag', checkScans, () => void (tags = (res) => half(res, TAGS.slice(0, 60)))],
    ['the delete of a bad file', checkScans, () => void ((tags = (res) => void res.writeHead(200).end(TAGS.replace('NO_THREATS_FOUND', 'THREATS_FOUND'))), (remove = (res) => half(res, '<')))],
    ['the list of the night job', removeOrphans, () => void (list = (res) => half(res, LIST.slice(0, 60)))],
    ['a delete of the night job', removeOrphans, () => void (remove = (res) => half(res, '<'))],
  ])('%s: the job ends within 25 seconds', async (_, job, breakIt) => {
    breakIt()
    const real = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => real(ms / 20))
    const ids = await waits(1)
    expect(await Promise.race([job(payload).catch((err: Error) => err.name), new Promise((ok) => setTimeout(ok, 25_000 / 20, 'still running'))])).not.toBe('still running')
    expect(asked.length).toBeGreaterThan(0)
    expect(await states(ids)).toEqual(['pending'])
  })
})

it('a storage that answers half and cuts: no file is refused or deleted for it', async () => {
  const ids = await waits(2)
  const half = (res: ServerResponse, text: string) => void res.write(text, () => setTimeout(() => res.destroy(), 20))
  bytes = (res) => half(res.writeHead(206, { 'content-length': 5, 'content-range': `bytes 0-4/${PDF.length}` }), '%P')
  await checkScans(payload)
  expect(await states(ids)).toEqual(['pending', 'pending'])
  tags = (res) => half(res.writeHead(200, { 'content-type': 'application/xml' }), TAGS.slice(0, 60))
  await checkScans(payload)
  expect(await states(ids)).toEqual(['pending', 'pending'])
  expect(asked.filter((line) => line.startsWith('DELETE'))).toEqual([])
})

// 9 seconds is an honest answer for the limit of 10. The clock is moved instead of waiting.
it('a storage that takes 9 seconds for each answer: the job ends before the next one starts, 2 minutes later', async () => {
  await waits(40)
  vi.useFakeTimers({ toFake: ['Date', 'performance'] })
  const from = Date.now()
  const real = s3().send as unknown as (...call: unknown[]) => Promise<unknown>
  vi.mocked(s3()).send = (async (...call: unknown[]) => {
    const answer = await real(...call)
    vi.setSystemTime(Date.now() + 9_000)
    return answer
  }) as never
  try {
    await checkScans(payload)
    expect((Date.now() - from) / 1000).toBeLessThan(120)
  } finally {
    s3().send = real as never
  }
})
