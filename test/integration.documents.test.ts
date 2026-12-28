import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { deletePerson } from '../src/accounts/deletePerson'
import { checkScans, removeOrphans } from '../src/documents/jobs'
import { readLog } from '../src/documents/log'
import { PREFIX } from '../src/documents/storage'
import { countDue, listDue, type Periods } from '../src/jobs/due'
import { PASSWORD, waiting } from './accounts.helpers'
import { applicant, staffBrowser } from './applications.helpers'
import { askLink, keyFor, open, PDF, put, record, removeDoc, scan, upload } from './documents.helpers'
import { objects, seen } from './fakeS3'
import { payloadInstance } from './helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const row = async (id: string) => (await q('SELECT * FROM student_documents WHERE id = $1', [id]))[0]
const log = async (id: string) => (await q('SELECT action, actor_user_id, actor_account_id, student_id FROM document_access_log WHERE document_id = $1 ORDER BY id', [id])).map((r) => r.action)

describe('a student uploads a paper, the scan passes, and it opens through one route', () => {
  it('pending until the scan, then clean, then a five-minute link that is logged', async () => {
    const s = await applicant(payload)
    const application = await s.start()
    const { id, filename, key } = await upload(s, application, 'cv', 'My CV.pdf')
    expect(await row(id)).toMatchObject({ scan_status: 'pending', student_id: s.id, application_id: application, original_name: 'My CV.pdf', uploaded_by_account_id: s.id, uploaded_by_user_id: null, mime_type: 'application/pdf', prefix: PREFIX })
    expect(filename).toMatch(/^[0-9a-f-]{36}\.pdf$/)
    expect(key).toBe(`${PREFIX}/${(await row(id))._objectkey}/${filename}`)
    expect(objects.get(key)?.body.equals(PDF)).toBe(true)
    expect(await log(id)).toEqual(['upload'])

    // Not even the student who sent it can open it before the scan.
    expect((await open(s, filename)).status).toBe(403)
    seen.length = 0
    await checkScans(payload)
    expect((await row(id)).scan_status).toBe('pending') // no tag yet
    expect(seen.filter((r) => r.startsWith('GET') && !r.endsWith('?tagging'))).toEqual([]) // and nothing was read

    scan(key)
    await checkScans(payload)
    expect(await row(id)).toMatchObject({ scan_status: 'clean', scanned_at: expect.any(Date) })
    const opened = await open(s, filename)
    expect(opened.status).toBe(302)
    const link = new URL(opened.location!)
    expect(link.searchParams.get('X-Amz-Expires')).toBe('300')
    expect(link.pathname).toBe(`/student-docs/${key}`)
    const file = await fetch(link)
    expect([file.status, Buffer.from(await file.arrayBuffer()).equals(PDF)]).toEqual([200, true])
    expect(await log(id)).toEqual(['upload', 'view'])

    // Each link handed out is a line, by whoever asked.
    const adviser = await staffBrowser(payload, 'adviser')
    expect((await open(adviser, filename)).status).toBe(302)
    const lines = await q('SELECT action, actor_user_id, actor_account_id, student_id FROM document_access_log WHERE document_id = $1 ORDER BY id', [id])
    expect(lines).toEqual([
      { action: 'upload', actor_user_id: null, actor_account_id: s.id, student_id: s.id },
      { action: 'view', actor_user_id: null, actor_account_id: s.id, student_id: s.id },
      { action: 'view', actor_user_id: adviser.id, actor_account_id: null, student_id: s.id },
    ])
    // The Admin's screen finds them by student, by staff member and by day.
    expect((await readLog(payload, { student: s.id })).map((r) => r.action)).toEqual(['view', 'view', 'upload'])
    expect((await readLog(payload, { staff: adviser.id })).map((r) => [r.action, r.original_name, r.student_email])).toEqual([['view', 'My CV.pdf', s.email]])
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date())
    expect(await readLog(payload, { student: s.id, from: today, to: today })).toHaveLength(3)
    expect(await readLog(payload, { student: s.id, to: '2020-01-01' })).toEqual([])
    for (const bad of [{ student: "x' OR 1=1 --" }, { staff: 'nope' }, { from: 'yesterday' }, { to: '2026-12-18; DROP TABLE x' }]) expect(await readLog(payload, bad), JSON.stringify(bad)).toEqual([])
  })

  it('the log names the student also when the upload asks for only some fields back', async () => {
    const s = await applicant(payload)
    const application = await s.start()
    for (const query of ['?select[docType]=true', '?select[student]=false', '?select[id]=false', '?depth=1']) {
      const link = (await askLink(s)).json
      await put(link)
      // openapi.json describes the whole answer, so a trimmed one is not checked against it.
      const made = await record(s, link, { application, docType: 'cv', originalName: 'cv.pdf' }, {}, query).catch(() => null)
      if (made) expect([query, made.status]).toEqual([query, 201])
      const [doc] = await q('SELECT id FROM student_documents WHERE filename = $1', [link.filename])
      expect(await q('SELECT action, actor_account_id, student_id FROM document_access_log WHERE document_id = $1', [doc.id]), query).toEqual([{ action: 'upload', actor_account_id: s.id, student_id: s.id }])
    }
  })

  it('a link stops working after five minutes', async () => {
    const s = await applicant(payload)
    const { filename, key } = await upload(s, await s.start())
    scan(key)
    await checkScans(payload)
    const link = new URL((await open(s, filename)).location!)
    const old = new Date(Date.now() - 301_000).toISOString().replace(/[-:]|\.\d+/g, '')
    link.searchParams.set('X-Amz-Date', old)
    expect((await fetch(link)).status).toBe(403)
  })
})

describe('the scan check', () => {
  const pending = async () => {
    const s = await applicant(payload)
    return { s, ...(await upload(s, await s.start())) }
  }

  it('an infected file is removed and the row says so; so is one the scan could not read', async () => {
    const [bad, locked, failed] = [await pending(), await pending(), await pending()]
    scan(bad.key, 'THREATS_FOUND')
    scan(locked.key, 'UNSUPPORTED') // a PDF with a password
    scan(failed.key, 'FAILED')
    await checkScans(payload)
    expect([(await row(bad.id)).scan_status, (await row(locked.id)).scan_status, (await row(failed.id)).scan_status]).toEqual(['infected', 'rejected', 'rejected'])
    for (const { key } of [bad, locked, failed]) expect(objects.has(key)).toBe(false)
    expect((await open(bad.s, bad.filename)).status).toBe(403)
  })

  it('a clean file whose content is not a PDF, or whose size is not the one declared, is rejected', async () => {
    const s = await applicant(payload)
    const application = await s.start()
    for (const [bytes, size] of [[Buffer.from('MZ not a pdf at all, renamed to .pdf'), 36], [PDF, PDF.length + 1]] as const) {
      const link = (await askLink(s, { filesize: size })).json
      expect((await put(link, bytes)).ok).toBe(true)
      const made = await record(s, link, { application, docType: 'cv' }, { size })
      expect(made.status).toBe(201)
      scan(keyFor(link))
      await checkScans(payload)
      expect((await row(made.json.doc.id)).scan_status).toBe('rejected')
      expect(objects.has(keyFor(link))).toBe(false)
    }
  })

  it('a row whose file never arrived is rejected, so the student uploads it again', async () => {
    const s = await applicant(payload)
    const link = (await askLink(s)).json
    const made = await record(s, link, { application: await s.start(), docType: 'cv' }) // no PUT
    expect(made.status).toBe(201)
    await checkScans(payload)
    expect((await row(made.json.doc.id)).scan_status).toBe('rejected')
  })

  it('the job fails while a file has waited half an hour for its scan, so the schedule shows it', async () => {
    const late = await pending()
    await q(`UPDATE student_documents SET created_at = now() - interval '31 minutes' WHERE id = $1`, [late.id])
    expect((await checkScans(payload)).late).toBeGreaterThanOrEqual(1)
    const res = await payload.jobs.queue({ task: 'scan-check', input: {} })
    const { jobStatus } = await payload.jobs.run()
    expect(jobStatus?.[res.id]?.status).toMatch(/^error/)
    scan(late.key)
    await checkScans(payload)
    expect((await row(late.id)).scan_status).toBe('clean')
  })
})

describe('files with no row', () => {
  it('the nightly job removes files over a day old that have no row, and keeps the rest', async () => {
    const s = await applicant(payload)
    const kept = await upload(s, await s.start())
    const orphan = `${PREFIX}/${crypto.randomUUID()}/${crypto.randomUUID()}.pdf`
    const fresh = `${PREFIX}/${crypto.randomUUID()}/${crypto.randomUUID()}.pdf`
    const outside = `other/${crypto.randomUUID()}.pdf`
    const day = new Date(Date.now() - 25 * 3600_000)
    for (const key of [orphan, fresh, outside]) objects.set(key, { body: PDF, type: 'application/pdf', tags: {}, modified: key === fresh ? new Date() : day })
    objects.get(kept.key)!.modified = day
    await removeOrphans(payload)
    expect([objects.has(orphan), objects.has(fresh), objects.has(outside), objects.has(kept.key)]).toEqual([false, true, true, true])
  })
})

describe('deleting', () => {
  it('a student deletes a file before sending; the log keeps one line that says so, without the name', async () => {
    const s = await applicant(payload)
    const { id, key } = await upload(s, await s.start())
    expect((await removeDoc(s, id)).status).toBe(200)
    expect(await row(id)).toBeUndefined()
    expect(objects.has(key)).toBe(false)
    expect(await q('SELECT action, actor_account_id FROM document_access_log WHERE document_id = $1', [id])).toEqual([{ action: 'delete', actor_account_id: s.id }])
    expect((await readLog(payload, { student: s.id }))[0]).toMatchObject({ action: 'delete', original_name: null, by_student: true })
  })

  it('what staff did with a file stays after it is gone, and the student leaves those lines with the account', async () => {
    const s = await applicant(payload)
    const adviser = await staffBrowser(payload, 'adviser')
    const sent = await s.sent()
    const [paper, theirs] = [await upload(s, sent), await upload(adviser, sent, 'cv')]
    for (const { key } of [paper, theirs]) scan(key)
    await checkScans(payload)
    for (const who of [s, adviser]) expect((await open(who, paper.filename)).status).toBe(302)
    expect((await removeDoc(adviser, paper.id)).status).toBe(200)
    const lines = (id: string) => q('SELECT action, actor_user_id AS staff, actor_account_id AS account, student_id AS student FROM document_access_log WHERE document_id = $1 ORDER BY id', [id])
    const by = { staff: adviser.id, account: null, student: s.id }
    expect(await lines(paper.id)).toEqual([{ action: 'view', ...by }, { action: 'delete', ...by }])
    expect((await readLog(payload, { staff: adviser.id })).filter((r) => r.original_name === null)).toMatchObject([
      { action: 'delete', staff_name: 'adviser', student_email: s.email, doc_type: null },
      { action: 'view', staff_name: 'adviser', student_email: s.email, doc_type: null },
    ])
    const [{ hash }] = await q('SELECT hash FROM accounts WHERE id = $1', [s.id])
    expect(await deletePerson(payload, s.id, { hash })).toBe(true)
    expect(await lines(paper.id)).toEqual([{ action: 'view', ...by, student: null }, { action: 'delete', ...by, student: null }])
    expect(await lines(theirs.id)).toEqual([{ action: 'upload', ...by, student: null }, { action: 'delete', staff: null, account: null, student: null }])
  })

  it('deleting an unsent application takes its files', async () => {
    const s = await applicant(payload)
    const application = await s.start()
    const [a, b] = [await upload(s, application), await upload(s, application, 'cv')]
    expect((await s.post(`/applications/${application}/delete`, {})).status).toBe(200)
    for (const f of [a, b]) {
      expect(await row(f.id)).toBeUndefined()
      expect(objects.has(f.key)).toBe(false)
      expect(await log(f.id)).toEqual(['delete'])
    }
  })

  it('deleting the account takes the papers, keeps enrolment proof without the student, whoever uploaded it (D-254), and blanks the log', async () => {
    const s = await applicant(payload)
    const adviser = await staffBrowser(payload, 'adviser')
    const draft = await s.start()
    const sent = await s.sent()
    const paper = await upload(s, sent)
    const loose = await upload(s, draft)
    const proof = await upload(adviser, sent, 'enrolment_proof')
    const ownProof = await upload(s, sent, 'enrolment_proof')
    for (const { key } of [proof, ownProof]) scan(key)
    await checkScans(payload)
    expect((await open(s, proof.filename)).status).toBe(302)
    const [{ hash }] = await q('SELECT hash FROM accounts WHERE id = $1', [s.id])
    expect(await deletePerson(payload, s.id, { hash })).toBe(true)
    expect([await row(paper.id), await row(loose.id)]).toEqual([undefined, undefined])
    expect([objects.has(paper.key), objects.has(loose.key), objects.has(ownProof.key), objects.has(proof.key)]).toEqual([false, false, true, true])
    for (const { id, filename } of [proof, ownProof]) {
      expect(await row(id)).toMatchObject({ student_id: null, uploaded_by_account_id: null, application_id: sent, doc_type: 'enrolment_proof' })
      expect((await open(adviser, filename)).status).toBe(302) // staff can still open it
      expect((await open(s, filename)).status).not.toBe(302) // the student's old login cannot
    }
    expect(await q('SELECT count(*)::int AS n FROM document_access_log WHERE student_id = $1 OR actor_account_id = $1', [s.id])).toEqual([{ n: 0 }])
    expect(await log(proof.id)).toEqual(['upload', 'view', 'view']) // kept with the proof
    expect(await log(ownProof.id)).toEqual(['upload', 'view'])
    expect(await log(paper.id)).toEqual(['delete'])
  })
})

describe('the data download', () => {
  it('lists the names of the files and never the files', async () => {
    const s = await applicant(payload)
    const { key } = await upload(s, await s.start(), 'english_test', 'IELTS result.pdf')
    const { json } = await s.post('/accounts/export', { format: 'json', currentPassword: PASSWORD })
    expect(json.documents).toEqual([{ name: 'IELTS result.pdf', kind: 'english_test', check: 'pending', applicationId: expect.any(String), uploadedBy: 'you', uploadedAt: expect.any(String) }])
    expect(JSON.stringify(json)).not.toContain(key.split('/')[1])
    expect((await s.post('/accounts/export', { format: 'pdf', currentPassword: PASSWORD })).status).toBe(200)
  })
})

it('clear-old-logs ends the lines of a deleted file together, a year after the delete, and never those of a file that is there', async () => {
  const s = await applicant(payload)
  const there = (await upload(s, await s.start())).id
  const [longGone, justGone] = [crypto.randomUUID(), crypto.randomUUID()]
  await q(`UPDATE document_access_log SET at = now() - interval '9 years' WHERE document_id = $1`, [there])
  await q(`INSERT INTO document_access_log (document_id, action, actor_user_id, at) VALUES
    ($1, 'view', gen_random_uuid(), now() - interval '14 months'), ($1, 'view', gen_random_uuid(), now() - interval '11 months'), ($1, 'delete', NULL, now() - interval '13 months'),
    ($2, 'view', gen_random_uuid(), now() - interval '9 years'), ($2, 'delete', NULL, now() - interval '11 months')`, [longGone, justGone])
  const periods = (await payload.findGlobal({ slug: 'retention-settings' })) as Periods
  const due = () => countDue(payload.db.drizzle, 'fileLog', new Date(), periods)
  const n = await due() // the number an Admin is shown; other test files may have left some
  expect(n).toBeGreaterThanOrEqual(3)
  const listed = await listDue(payload.db.drizzle, 'fileLog', new Date(), periods)
  expect([listed.ids.length, listed.counts.fileLog?.found]).toEqual([n, n])
  await payload.jobs.queue({ task: 'clear-old-logs', input: {} })
  await payload.jobs.run()
  expect(await due()).toBe(0)
  expect(await log(longGone)).toEqual([])
  expect(await log(justGone)).toEqual(['view', 'delete'])
  expect(await log(there)).toEqual(['upload'])
  await q('DELETE FROM document_access_log WHERE document_id = ANY($1)', [[justGone, there]])
})
