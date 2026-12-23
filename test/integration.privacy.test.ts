import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { api, fakeMail, settle, waiting } from './accounts.helpers'
import { applicant, staffBrowser } from './applications.helpers'
import { newCompany, waitingInvite } from './companies.helpers'
import { open, scan, upload } from './documents.helpers'
import { publish } from './facts.helpers'
import { objects } from './fakeS3'
import { payloadInstance } from './helpers'
import { quoteBody, quotesOf, signupBody, signupsOf } from './leads.helpers'
import { newSlot } from './portal.helpers'
import { ask, erase, exported, find, PERSON, REF, shown } from './privacy.helpers'
import { checkScans } from '../src/documents/jobs'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let admin: Awaited<ReturnType<typeof staffBrowser>>
let adviser: typeof admin
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  admin = await staffBrowser(payload, 'admin')
  adviser = await staffBrowser(payload, 'adviser')
})
afterAll(() => {
  vi.unstubAllEnvs()
  return payload.destroy()
})
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const leadsFor = async (email: string) => {
  await api('POST', '/quote-requests/submit', quoteBody({ email }))
  await api('POST', '/signups/subscribe', signupBody({ email }))
  await settle()
}
const isPdf = async (email: string) => {
  const res = await admin.fetch('POST', PERSON, JSON.stringify({ action: 'export', format: 'pdf', email, requestCameFromThisAddress: true, reference: REF }))
  return [res.status, Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString()]
}

it('a student with everything: found, exported, deleted, and what stays is found again under the same address', async () => {
  const s = await applicant(payload, { name: 'Full Person' })
  const [sent, draft] = [await s.sent(), await s.start()]
  const slot = await newSlot(payload, adviser.id, undefined, s.id)
  await s.post('/messages/send', { body: 'Own words' })
  await s.post('/saved-items/save', { course: (await publish(payload, 'courses')).id })
  await leadsFor(s.email)
  const passport = await upload(s, sent)
  const ownProof = await upload(s, sent, 'enrolment_proof', 'Registered.pdf')
  const proof = await upload(admin, sent, 'enrolment_proof', 'Offer letter.pdf')
  const waitingScan = await upload(s, draft, 'cv', 'My CV.pdf')
  for (const { key } of [passport, ownProof, proof]) scan(key)
  await checkScans(payload)
  await settle()
  mail.length = 0

  const found = await find(admin, s.email)
  expect(found).toMatchObject({
    account: {
      id: s.id, kind: 'student', emailConfirmed: true, companies: [],
      counts: { savedItems: 1, messages: 1, signIns: 1, consultations: 1, futureBookings: 1, draftApplications: 1, openApplications: 1, closedApplications: 0 },
    },
    caseRecords: [], companyInvites: 0, quoteRequests: [{ status: 'new', stays: false }], signups: [{ confirmed: false }],
  })
  expect(found.papers.map((p: Record<string, unknown>) => [p.name, p.file, p.stays, p.addedBy])).toEqual([
    ['My CV.pdf', null, false, 'the student'], // not scanned: no way to open it
    ['Offer letter.pdf', proof.filename, true, 'IEC'],
    ['Registered.pdf', ownProof.filename, true, 'the student'], // stays too, whoever added it (D-254)
    ['My passport.pdf', passport.filename, false, 'the student'],
  ])
  expect(JSON.stringify(found)).not.toMatch(/Full Person|test\.invalid|Own words/) // counts and kinds only

  // Opening one from the screen is the logged five-minute link.
  const opened = await open(admin, found.papers[3].file)
  expect([opened.status, new URL(opened.location!).searchParams.get('X-Amz-Expires')]).toEqual([302, '300'])
  expect(await q(`SELECT actor_user_id, student_id FROM document_access_log WHERE document_id = $1 AND action = 'view'`, [passport.id])).toEqual([{ actor_user_id: admin.id, student_id: s.id }])

  const file = await exported(admin, s.email)
  expect(file).toMatchObject({
    account: { name: 'Full Person', email: s.email },
    messages: { newest: [{ text: 'Own words' }] }, consultations: [{}], savedItems: [{}], quoteRequests: { total: 1 }, signups: [{}],
    applications: [{ id: draft }, { id: sent }], documents: [{ name: 'My CV.pdf' }, { name: 'Offer letter.pdf' }, { name: 'Registered.pdf' }, { name: 'My passport.pdf' }],
  })
  for (const hidden of [passport.filename, passport.key, '%PDF']) expect(JSON.stringify(file)).not.toContain(hidden) // names, never the papers or a way to them
  expect(await isPdf(s.email)).toEqual([200, '%PDF-'])
  expect(await q('SELECT 1 FROM accounts WHERE id = $1', [s.id]), 'reading changes nothing').toHaveLength(1)

  expect((await erase(admin, s.email)).status).toBe(200)
  await settle()
  expect(mail.map((m) => [m.to, m.subject]).sort()).toEqual([[adviser.email, 'Consultation cancelled'], [s.email, 'Your account was deleted']].sort())
  expect(mail.find((m) => m.to === s.email)!.html, 'the email says what is kept').toContain('any proof of enrolment')
  expect(await q('SELECT 1 FROM accounts WHERE id = $1', [s.id])).toEqual([])
  expect((await q('SELECT booked_by_id FROM consultation_slots WHERE id = $1', [slot]))[0].booked_by_id).toBeNull()
  expect([await quotesOf(payload, s.email), await signupsOf(payload, s.email)]).toEqual([[], []])
  expect([passport, waitingScan, proof, ownProof].map((d) => objects.has(d.key))).toEqual([false, false, true, true])

  // The account is gone; the short record and the proof are still found by the copied address, and only shown.
  const after = await find(admin, s.email)
  expect(after).toMatchObject({ account: null, caseRecords: [{ id: sent, outcome: 'withdrawn', closedAt: expect.any(String) }], papers: [{ name: 'Offer letter.pdf', stays: true }, { name: 'Registered.pdf', stays: true }], quoteRequests: [], signups: [] })
  expect((await open(admin, after.papers[0].file)).status).toBe(302)
  const rest = await exported(admin, s.email)
  expect(rest).toMatchObject({
    account: null, applications: [], messages: { total: 0 }, documents: [{ name: 'Offer letter.pdf', applicationId: sent }, { name: 'Registered.pdf', applicationId: sent }],
    caseRecords: { total: 1, newest: [{ id: sent, studentName: 'Full Person', studentEmail: s.email, outcome: 'withdrawn', answers: {} }] },
  })
  expect(await isPdf(s.email)).toEqual([200, '%PDF-'])
  expect((await ask(admin, 'delete', s.email, { ...shown(found.account), typedAgain: s.email })).status, 'the record cannot be deleted here').toBe(409)
  expect(await q('SELECT 1 FROM applications WHERE id = $1', [sent])).toHaveLength(1)

  // The same person comes back: the new account and the old record are both theirs.
  const again = await signedIn(payload, { email: s.email })
  expect(await find(admin, s.email)).toMatchObject({ account: { id: again.id }, caseRecords: [{ id: sent }], papers: [{ stays: true }, { stays: true }] })
  expect(await exported(admin, s.email)).toMatchObject({ account: { id: again.id }, caseRecords: { total: 1 } })
})

it('saved items are read as the person: something that left the site has no title, though the Admin could read it', async () => {
  const s = await signedIn(payload)
  const course = await publish(payload, 'courses')
  await s.post('/saved-items/save', { course: course.id })
  await q('UPDATE courses SET archived_at = now() WHERE id = $1', [course.id])
  expect((await exported(admin, s.email)).savedItems).toMatchObject([{ id: course.id, title: null }])
})

it('an account that was warned as unused: both dates are in the file, and the PDF can be made', async () => {
  const s = await signedIn(payload)
  await q(`UPDATE accounts SET dormant_warned_at = '2026-12-01T10:00:00Z', dormant_delete_after = '2026-12-31T10:00:00Z' WHERE id = $1`, [s.id])
  expect((await exported(admin, s.email)).account).toMatchObject({ dormantWarnedAt: '2026-12-01T10:00:00.000Z', dormantDeleteAfter: '2026-12-31T10:00:00.000Z' })
  expect(await isPdf(s.email)).toEqual([200, '%PDF-'])
})

describe('company people', () => {
  it('the last admin, then the last person: said before the delete, and the company and its quotes stay', async () => {
    const co = await newCompany(payload, mail, await staffBrowser(payload, 'sales'), { companyName: 'Stays Ltd' })
    const { email } = co.admin
    expect(await find(admin, email)).toMatchObject({ account: { kind: 'company', companies: [{ name: 'Stays Ltd', lastPerson: false, lastAdmin: true }] }, quoteRequests: [{ stays: true }] })
    expect((await find(admin, co.member.email)).account.companies).toEqual([{ name: 'Stays Ltd', lastPerson: false, lastAdmin: false }])
    const file = await exported(admin, email)
    expect(file).toMatchObject({ account: { kind: 'company', id: co.admin.id }, companies: [{ company: 'Stays Ltd', role: 'company_admin' }], quoteRequests: { total: 1, newest: [{ companyName: 'Stays Ltd', email }] } })
    expect(JSON.stringify(file)).not.toContain(co.member.email)
    expect(await isPdf(email)).toEqual([200, '%PDF-'])

    mail.length = 0
    expect((await erase(admin, email)).status).toBe(200)
    await settle()
    expect(mail.map((m) => m.to)).toEqual([email])
    expect(mail[0].html).toContain('your place in each company')
    expect(await quotesOf(payload, email)).toHaveLength(1)
    expect((await find(admin, co.member.email)).account.companies).toEqual([{ name: 'Stays Ltd', lastPerson: true, lastAdmin: false }])
    expect((await erase(admin, co.member.email)).status).toBe(200)
    expect(await q('SELECT 1 FROM companies WHERE id = $1', [co.company])).toHaveLength(1)
  })

  it('an address that was only invited is found and exported', async () => {
    const co = await newCompany(payload, mail, await staffBrowser(payload, 'sales'), { companyName: 'Invites Ltd' })
    const { email } = await waitingInvite(payload, co.admin, co.company)
    expect(await find(admin, email)).toMatchObject({ account: null, companyInvites: 1 })
    const file = await exported(admin, email)
    expect(file.companyInvites).toMatchObject([{ company: 'Invites Ltd', role: 'member' }])
    expect(JSON.stringify(file)).not.toMatch(/token|hash/i)
    expect(await isPdf(email)).toEqual([200, '%PDF-'])
  })
})

it('someone with no account: the quotes and sign-ups are found and exported here, and deleted by the other half as before', async () => {
  const email = `only-leads-${crypto.randomUUID()}@test.invalid`
  await leadsFor(email)
  expect(await find(admin, email)).toMatchObject({ account: null, quoteRequests: [{ stays: false }], signups: [{ pillar: '5' }] })
  expect(await exported(admin, email)).toMatchObject({ account: null, quoteRequests: { total: 1, newest: [{ email }] }, signups: [{ email }] })
  expect(await isPdf(email)).toEqual([200, '%PDF-'])
  expect((await admin.send('POST', '/leads/privacy', { action: 'delete', email, requestCameFromThisAddress: true, reference: REF })).body).toEqual({ deleted: { quoteRequests: 1, signups: 1 } })
  expect(await find(admin, email)).toEqual({ account: null, papers: [], caseRecords: [], companyInvites: 0, quoteRequests: [], signups: [] })
})

it('the newest 100 quotes and the total are in the file, with an account and without', async () => {
  const s = await signedIn(payload)
  const alone = `many-${crypto.randomUUID()}@test.invalid`
  for (const email of [s.email, alone]) await q(`INSERT INTO quote_requests (company_name, contact_name, email, topic) SELECT 'Many Ltd', 'c', $1, 'Other' FROM generate_series(1, 120)`, [email])
  try {
    const [withAccount, without] = [await exported(admin, s.email), await exported(admin, alone)]
    expect([withAccount.quoteRequests.total, withAccount.quoteRequests.newest.length]).toEqual([120, 100])
    expect([without.quoteRequests.total, without.quoteRequests.newest.length]).toEqual([120, 100])
  } finally {
    await q(`DELETE FROM quote_requests WHERE company_name = 'Many Ltd'`)
  }
})
