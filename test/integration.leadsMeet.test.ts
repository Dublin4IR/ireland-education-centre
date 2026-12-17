import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PASSWORD, api, fakeMail, settle, waiting } from './accounts.helpers'
import { applicant } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { q, quoteBody, quotesOf, signupBody, signupsOf } from './leads.helpers'
import { newSlot } from './portal.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

// Where leads meet the account features: one person who sent a quote and signed up with the address of an account that
// also holds applications, a booked consultation and messages.
let payload: Payload
let mail: ReturnType<typeof fakeMail>
let admin: Browser
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  admin = new Browser()
  await admin.enrol((await newStaff(payload, 'admin')).email)
})
afterAll(() => {
  vi.unstubAllEnvs()
  return payload.destroy()
})
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})

const everything = async () => {
  const s = await applicant(payload)
  const adviser = await newStaff(payload, 'adviser')
  const [sent, draft] = [await s.sent(), await s.start()]
  const slot = await newSlot(payload, adviser.id, undefined, s.id)
  const words = `Private words of ${s.id}`
  await s.post('/messages/send', { body: words })
  await api('POST', '/quote-requests/submit', quoteBody({ email: s.email, message: 'Quote of the same person' }))
  await api('POST', '/signups/subscribe', signupBody({ email: s.email }))
  await settle()
  mail.length = 0
  const rest = async () => ({
    account: (await q(payload, 'SELECT 1 FROM accounts WHERE id = $1', [s.id])).length,
    applications: (await q(payload, 'SELECT id, submitted_at IS NOT NULL AS sent, answers IS NOT NULL AS has_answers FROM applications WHERE student_id = $1 ORDER BY submitted_at NULLS LAST', [s.id])).length,
    slot: (await q(payload, 'SELECT booked_by_id FROM consultation_slots WHERE id = $1', [slot]))[0].booked_by_id,
    messages: (await q(payload, 'SELECT 1 FROM messages WHERE body = $1', [words])).length,
  })
  return { s, sent, draft, slot, words, rest }
}
const privacy = (email: string, action: string) => admin.send('POST', '/leads/privacy', { email, action, requestCameFromThisAddress: true })

describe('the privacy tool for an address that also has an account with applications, a booking and messages', () => {
  it('finds, exports and deletes the quote and the sign-up and nothing else', async () => {
    const { s, words, rest } = await everything()
    const before = await rest()
    expect(before).toEqual({ account: 1, applications: 2, slot: s.id, messages: 1 })

    const found = await privacy(s.email, 'find')
    expect(found.status).toBe(200)
    expect(Object.keys(found.body).sort()).toEqual(['quoteRequests', 'signups'])
    expect(found.body.quoteRequests).toHaveLength(1)
    expect(found.body.signups).toHaveLength(1)

    const exported = await privacy(s.email, 'export')
    expect(exported.status).toBe(200)
    expect(exported.body.quoteRequests[0]).toMatchObject({ email: s.email.toLowerCase(), message: 'Quote of the same person' })
    const text = JSON.stringify(exported.body)
    expect(text).not.toContain(words) // no message of the account
    expect(text).not.toMatch(/partner_name|courseTitle|answers|booked/i) // no application or booking
    expect(await rest()).toEqual(before) // reading changed nothing

    const deleted = await privacy(s.email, 'delete')
    expect(deleted).toMatchObject({ status: 200, body: { deleted: { quoteRequests: 1, signups: 1 } } })
    expect(await quotesOf(payload, s.email)).toEqual([])
    expect(await signupsOf(payload, s.email)).toEqual([])
    expect(await rest()).toEqual(before) // the account, both applications, the booking and the message are all still there
    expect((await privacy(s.email, 'find')).body).toEqual({ quoteRequests: [], signups: [] })
  })

  it('shows the same leads in the person\u2019s own download beside applications, bookings and messages', async () => {
    const { s, words } = await everything()
    const data = (await s.post('/accounts/export', { format: 'json', currentPassword: PASSWORD })).json
    expect(data.quoteRequests.total).toBe(1)
    expect(data.quoteRequests.newest[0].message).toBe('Quote of the same person')
    expect(data.signups).toHaveLength(1)
    expect(data.applications).toHaveLength(2)
    expect(data.consultations).toHaveLength(1)
    expect(data.messages.newest.map((m: { text: string }) => m.text)).toEqual([words])
    // The administrator's tool never gives these away: it is the other way round, only the leads.
    expect(Object.keys((await privacy(s.email, 'export')).body).sort()).toEqual(['quoteRequests', 'signups'])
  })

  it('deleting the account removes the leads with its applications, booking and messages, in one go', async () => {
    const { s, sent, rest } = await everything()
    expect((await s.post('/accounts/delete', { currentPassword: PASSWORD })).status).toBe(200)
    await settle()
    expect(await quotesOf(payload, s.email)).toEqual([])
    expect(await signupsOf(payload, s.email)).toEqual([])
    expect(await rest()).toEqual({ account: 0, applications: 0, slot: null, messages: 0 })
    // The sent application stays as a short closed record without the student and without answers (doc 07 7.2).
    expect(await q(payload, 'SELECT outcome, student_id, answers FROM applications WHERE id = $1', [sent])).toEqual([{ outcome: 'withdrawn', student_id: null, answers: null }])
  })
})
