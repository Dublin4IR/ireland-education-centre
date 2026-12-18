import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { deletePerson } from '../src/accounts/deletePerson'
import { checkScans } from '../src/documents/jobs'
import { fakeMail, waiting } from './accounts.helpers'
import { applicant, staffBrowser } from './applications.helpers'
import { newCompany, q } from './companies.helpers'
import { askLink, open, raw, removeDoc, scan, upload } from './documents.helpers'
import { objects } from './fakeS3'
import { payloadInstance } from './helpers'

// Where company accounts (M10) and student documents (M8) meet.
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let company: Awaited<ReturnType<typeof newCompany>>
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  company = await newCompany(payload, mail, await staffBrowser(payload, 'sales'))
})
afterAll(() => payload.destroy())

const paper = async () => {
  const s = await applicant(payload)
  const application = await s.sent()
  const doc = await upload(s, application)
  scan(doc.key)
  await checkScans(payload)
  expect((await open(s, doc.filename)).status).toBe(302)
  return { s, doc }
}

it("a company admin or member gets nothing from the document routes: no link, no list, no file, no delete", async () => {
  const { doc } = await paper()
  for (const who of [company.admin, company.member]) {
    // [upload link, list, read one, open the file, delete], as for any account that is not a student
    const got = [await askLink(who), await raw(who, 'GET', '/student-documents'), await raw(who, 'GET', `/student-documents/${doc.id}`), await open(who, doc.filename), await removeDoc(who, doc.id)]
    expect(got.map((g) => g.status)).toEqual([403, 403, 403, 403, 403])
  }
  expect(await q(payload, 'SELECT 1 FROM student_documents WHERE id = $1', [doc.id])).toHaveLength(1)
  expect(await q(payload, "SELECT action FROM document_access_log WHERE document_id = $1 AND action <> 'upload'", [doc.id])).toEqual([{ action: 'view' }]) // the student's own
})

it("deleting a student whose quote became a company takes the papers and keeps the company's quote", async () => {
  const { s, doc } = await paper()
  const [{ email }] = await q(payload, 'SELECT email FROM accounts WHERE id = $1', [s.id])
  const [{ id: quote }] = await q(payload, `INSERT INTO quote_requests (company_name, contact_name, email, topic, team_size, company_id) VALUES ('Example Ltd', 'Sam Test', $1, 'Other', 5, $2) RETURNING id`, [email, company.company])
  expect(await deletePerson(payload, s.id)).toBe(true)
  expect(await q(payload, 'SELECT 1 FROM student_documents WHERE id = $1', [doc.id])).toEqual([])
  expect(objects.has(doc.key)).toBe(false)
  expect(await q(payload, 'SELECT 1 FROM quote_requests WHERE id = $1', [quote])).toHaveLength(1)
  expect(await q(payload, 'SELECT count(*)::int AS n FROM company_members WHERE company_id = $1 AND account_id IS NOT NULL', [company.company])).toEqual([{ n: 2 }])
  expect(await q(payload, 'SELECT 1 FROM document_access_log WHERE student_id = $1 OR actor_account_id = $1', [s.id])).toEqual([])
})

it("deleting a company person leaves every student's papers and their log alone", async () => {
  const { doc } = await paper()
  const before = await q(payload, 'SELECT * FROM document_access_log WHERE document_id = $1 ORDER BY id', [doc.id])
  expect(await deletePerson(payload, company.member.id)).toBe(true)
  expect(await q(payload, 'SELECT 1 FROM company_members WHERE account_id = $1', [company.member.id])).toEqual([])
  expect(await q(payload, 'SELECT 1 FROM student_documents WHERE id = $1', [doc.id])).toHaveLength(1)
  expect(objects.has(doc.key)).toBe(true)
  expect(await q(payload, 'SELECT * FROM document_access_log WHERE document_id = $1 ORDER BY id', [doc.id])).toEqual(before)
})
