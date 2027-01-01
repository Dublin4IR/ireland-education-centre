import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { api, PASSWORD, fakeMail, newAccount, settle, waiting } from './accounts.helpers'
import { newStaff, payloadInstance, staff } from './helpers'
import { MEET, newMeet, newSlot, staffMember, students } from './portal.helpers'
// After the helpers: they load the app's config, which the mock of next/headers below needs first.
import { deletePerson } from '../src/accounts/deletePerson'
import { ConsultationsView } from '../src/components/ConsultationsView'
import { bookSlot, cancelBooking, giveSlot, releaseSlots, studentTimes } from '../src/consultations/slots'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let adviser: Awaited<ReturnType<typeof staffMember>>
let admin: typeof adviser
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
})
afterAll(async () => {
  // Free slots left behind would fill the list of the 1,000 soonest.
  await q(`DELETE FROM consultation_slots s USING users u WHERE u.id = s.adviser_id AND u.email LIKE '%@test.invalid'`)
  await payload.destroy()
})
beforeEach(async () => {
  adviser = await staffMember(payload, 'adviser')
  admin = await staffMember(payload, 'admin')
  mail.length = 0
  waiting.length = 0
})
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const slotRow = async (id: string) => (await q('SELECT * FROM consultation_slots WHERE id = $1', [id]))[0]
const WITHDRAWN = { booked_by_id: null, booked_by_staff_id: null, booked_at: expect.any(Date), cancelled_at: expect.any(Date) }
const sent = () => mail.map((m) => [m.to, m.subject]).sort()
const OWN = 'https://meet.google.com/own-bloc-kxy' // never on a time that was booked and cancelled
const NEW = newMeet
const BLOCK = { date: '2035-03-25', start: '10:00', end: '11:40', meetLink: `${OWN}?authuser=1` } // the day the clocks change

describe('opening a block', () => {
  it('makes one slot per 30 minutes for the signed-in Adviser, whatever else the body says', async () => {
    const res = await adviser.post('/consultation-slots/open', { ...BLOCK, adviser: admin.id, adviser_id: admin.id, bookedBy: admin.id, bookedByStaff: admin.id })
    expect(res).toEqual({ status: 200, body: { message: '3 times opened.' } })
    const rows = await q('SELECT starts_at, length_minutes::int, meet_link, booked_by_id, booked_by_staff_id, cancelled_at FROM consultation_slots WHERE adviser_id = $1 ORDER BY starts_at', [adviser.id])
    expect(rows.map((r) => r.starts_at.toISOString())).toEqual(['2035-03-25T09:00:00.000Z', '2035-03-25T09:30:00.000Z', '2035-03-25T10:00:00.000Z'])
    expect(rows[0]).toMatchObject({ length_minutes: 30, meet_link: OWN, booked_by_id: null, booked_by_staff_id: null, cancelled_at: null })
    expect(await q('SELECT 1 FROM consultation_slots WHERE adviser_id = $1', [admin.id])).toEqual([])
  })

  it('refuses the past, bad times, other links and an overlap with own slots, but not next to them or another Adviser\'s', async () => {
    const open = async (more: object, by = adviser) => (await by.post('/consultation-slots/open', { ...BLOCK, ...more })).status
    expect(await open({})).toBe(200)
    for (const more of [{ date: '2026-01-05' }, { date: '2035-02-30' }, { end: '10:20' }, { meetLink: 'https://zoom.test.invalid/1' }, { meetLink: 'https://meet.google.com@evil.test.invalid/a' }, { start: null }]) {
      expect(await open(more), JSON.stringify(more)).toBe(400)
    }
    for (const more of [{}, { start: '11:15', end: '12:15' }, { start: '09:00', end: '10:45' }, { start: '10:20', end: '10:50' }]) expect(await open(more), JSON.stringify(more)).toBe(409)
    expect(await open({ start: '11:30', end: '12:00' })).toBe(200)
    expect(await open({ start: '09:00', end: '10:00' })).toBe(200)
    expect(await open({}, admin)).toBe(200)
  })

  it('the same block sent five times at once is opened once', async () => {
    const all = await Promise.all(Array.from({ length: 5 }, () => adviser.post('/consultation-slots/open', BLOCK)))
    expect(all.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409])
    expect(await q('SELECT 1 FROM consultation_slots WHERE adviser_id = $1', [adviser.id])).toHaveLength(3)
  })

  it('a withdrawn time that nobody had booked can be opened again with the same link', async () => {
    await adviser.post('/consultation-slots/open', BLOCK)
    for (const { id } of await q('SELECT id FROM consultation_slots WHERE adviser_id = $1', [adviser.id])) expect((await adviser.post('/consultation-slots/withdraw', { slot: id })).status).toBe(200)
    expect((await adviser.post('/consultation-slots/open', BLOCK)).status).toBe(200)
  })
})

describe('booking and cancelling', () => {
  it('books, shows the link to the student, emails both the time without the link, and cancelling withdraws the time', async () => {
    const [s, next] = await students(payload, 2)
    const slot = await newSlot(payload, adviser.id)
    const mine = async (who = s) => (await api('GET', '/consultation-slots/mine', undefined, { cookie: who.cookie })).json.bookings
    const free = async () => ((await api('GET', '/consultation-slots/free', undefined, { cookie: next.cookie })).json.slots as { id: string }[]).some((f) => f.id === slot)
    expect(await free()).toBe(true)

    expect((await s.post('/consultation-slots/book', { slot })).status).toBe(200)
    expect(await mine()).toMatchObject([{ id: slot, lengthMinutes: 30, adviserName: 'adviser', meetLink: MEET }])
    expect(await mine(next)).toEqual([])
    expect(await free()).toBe(false)
    expect(mail).toEqual([]) // only once the answer is out
    await settle()
    expect(sent()).toEqual([[adviser.email, 'Consultation booked'], [s.email, 'Consultation booked']].sort())
    for (const { html } of mail) {
      expect(html).toMatch(/(Greenwich Mean|Irish Standard) Time \(the time in Dublin\)/)
      expect(html).not.toContain('meet.google.com')
    }
    expect(mail.find((m) => m.to === adviser.email)!.html).not.toContain(s.email)

    mail.length = 0
    expect((await next.post('/consultation-slots/cancel', { slot })).status).toBe(409) // not theirs
    expect((await s.post('/consultation-slots/cancel', { slot })).status).toBe(200)
    expect((await s.post('/consultation-slots/cancel', { slot })).status).toBe(409)
    expect(await slotRow(slot)).toMatchObject(WITHDRAWN)
    await settle()
    expect(sent()).toEqual([[adviser.email, 'Consultation cancelled'], [s.email, 'Consultation cancelled']].sort())
    const told = mail.find((m) => m.to === adviser.email)!.html
    expect(told).toContain('open it again with a new Google Meet link')
    expect(told).not.toMatch(/free again|meet\.google\.com/)
    expect(await mine()).toEqual([])
    expect(await free()).toBe(false)
    for (const who of [next, s]) expect((await who.post('/consultation-slots/book', { slot })).status).toBe(409)
    expect((await adviser.post('/consultation-slots/book-for', { slot, email: next.email })).status).toBe(409)
  })

  it('20 students on one slot at once: exactly one wins', async () => {
    const slot = await newSlot(payload, adviser.id)
    const all = await students(payload, 20)
    const answers = await Promise.all(all.map((s) => s.post('/consultation-slots/book', { slot })))
    expect(answers.map((a) => a.status).sort()).toEqual([200, ...Array(19).fill(409)])
    const winner = all[answers.findIndex((a) => a.status === 200)]
    expect((await slotRow(slot)).booked_by_id).toBe(winner.id)
    await settle()
    expect(mail).toHaveLength(2)
  })

  it('one student booking five slots at once gets one, and no second until it is cancelled, withdrawn or running', async () => {
    const [s] = await students(payload, 1)
    const slots = []
    for (let i = 1; i <= 5; i++) slots.push(await newSlot(payload, adviser.id, `now() + interval '${i} days'`))
    const answers = await Promise.all(slots.map((slot) => s.post('/consultation-slots/book', { slot })))
    expect(answers.map((a) => a.status).sort()).toEqual([200, ...Array(4).fill(409)])
    await q('DELETE FROM form_rate') // the next hour
    const booked = slots[answers.findIndex((a) => a.status === 200)]
    const [second, third] = slots.filter((id) => id !== booked)
    expect((await s.post('/consultation-slots/book', { slot: second })).json.errors[0].message).toContain('already')
    await adviser.post('/consultation-slots/withdraw', { slot: booked })
    expect((await s.post('/consultation-slots/book', { slot: second })).status).toBe(200)
    await q(`UPDATE consultation_slots SET starts_at = now() - interval '10 minutes' WHERE id = $1`, [second])
    expect((await s.post('/consultation-slots/book', { slot: third })).status).toBe(200)
    // The link of the running one is still there.
    const { json } = await api('GET', '/consultation-slots/mine', undefined, { cookie: s.cookie })
    expect(json.bookings.map((b: { id: string }) => b.id)).toEqual([second, third])
  })

  it('booking closes 2 hours before the start, and cancelling at the start: one millisecond decides', async () => {
    const [s] = await students(payload, 1)
    const START = '2035-05-01T12:00:00.000Z'
    const slot = await newSlot(payload, adviser.id, `'${START}'`)
    const { drizzle } = payload.db
    const before = (ms: number) => sql`${new Date(Date.parse(START) - ms).toISOString()}::timestamptz`
    const HOURS_2 = 2 * 60 * 60 * 1000
    const book = (ms: number) => drizzle.transaction((tx) => bookSlot(tx, s.id, slot, before(ms))).then(() => true, () => false)
    expect(await book(HOURS_2 - 1)).toBe(false)
    expect(await book(HOURS_2)).toBe(false)
    expect(await book(HOURS_2 + 1)).toBe(true)
    expect(await cancelBooking(drizzle, s.id, slot, before(0))).toBeUndefined()
    expect(await cancelBooking(drizzle, s.id, slot, before(1))).toMatchObject({ adviser_id: adviser.id })
  })

  it('keeps the same limits over HTTP, on the real clock', async () => {
    const [s] = await students(payload, 1)
    const near = await newSlot(payload, adviser.id, `now() + interval '119 minutes'`)
    const far = await newSlot(payload, adviser.id, `now() + interval '122 minutes'`)
    const { json } = await api('GET', '/consultation-slots/free', undefined, { cookie: s.cookie })
    const ids = json.slots.map((f: { id: string }) => f.id)
    expect([ids.includes(near), ids.includes(far)]).toEqual([false, true])
    expect((await s.post('/consultation-slots/book', { slot: near })).status).toBe(409)
    expect((await s.post('/consultation-slots/book', { slot: far })).status).toBe(200)
    await q(`UPDATE consultation_slots SET starts_at = now() + interval '1 minute' WHERE id = $1`, [far])
    expect((await s.post('/consultation-slots/cancel', { slot: far })).status).toBe(200) // any time until the start
    await q(`UPDATE consultation_slots SET starts_at = now() - interval '1 second', booked_by_id = $2 WHERE id = $1`, [far, s.id])
    expect((await s.post('/consultation-slots/cancel', { slot: far })).status).toBe(409)
  })

  it('a withdrawn or missing slot cannot be booked', async () => {
    const [s] = await students(payload, 1)
    const slot = await newSlot(payload, adviser.id)
    await adviser.post('/consultation-slots/withdraw', { slot })
    for (const id of [slot, crypto.randomUUID()]) expect((await s.post('/consultation-slots/book', { slot: id })).status).toBe(409)
    for (const id of ['x', null, undefined, [slot], { equals: slot }]) expect((await s.post('/consultation-slots/book', { slot: id })).status).toBe(400)
  })

  it('stops after 5 bookings an hour, at most 20 emails, and never refuses to cancel a real booking', async () => {
    const [s] = await students(payload, 1)
    let slot = await newSlot(payload, adviser.id)
    const status = async (action: 'book' | 'cancel') => {
      const { status } = await s.post(`/consultation-slots/${action}`, { slot })
      await settle() // now, while it is true: a booking that is cancelled already is told to nobody
      return status
    }
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 10 && i === 4; j++) expect(await status('cancel')).toBe(409) // nothing to cancel: these must not count either
      expect(await status('book')).toBe(200)
      if (i < 4) {
        expect(await status('cancel')).toBe(200)
        slot = await newSlot(payload, adviser.id)
      }
    }
    expect(await status('book')).toBe(429)
    expect(await status('cancel')).toBe(200)
    expect(await status('book')).toBe(429)
    expect(mail).toHaveLength(20)
  })
})

describe('staff book and cancel for a student', () => {
  it('by email or by id, in any Adviser\'s time: both get an email that fits, and the student has it like their own', async () => {
    const [s] = await students(payload, 1)
    const helper = await staffMember(payload, 'adviser')
    for (const [by, whom] of [[helper, { email: ` ${s.email.toUpperCase()} ` }], [admin, { student: s.id }]] as const) {
      const slot = await newSlot(payload, adviser.id)
      mail.length = 0
      expect((await by.post('/consultation-slots/book-for', { slot, ...whom })).status).toBe(200)
      expect((await slotRow(slot)).booked_by_id).toBe(s.id)
      const { json } = await api('GET', '/consultation-slots/mine', undefined, { cookie: s.cookie })
      expect(json.bookings).toMatchObject([{ id: slot, meetLink: MEET }])
      await settle()
      expect(sent()).toEqual([[adviser.email, 'Consultation booked'], [s.email, 'Consultation booked']].sort())
      expect(mail.find((m) => m.to === s.email)!.html).toContain('We booked a consultation for you')
      expect(mail.find((m) => m.to === adviser.email)!.html).not.toContain(s.email)

      mail.length = 0
      expect((await by.post('/consultation-slots/cancel-for', { slot, student: s.id })).status).toBe(200)
      expect(await slotRow(slot)).toMatchObject({ ...WITHDRAWN, booked_by_id: s.id, booked_by_staff_id: by.id }) // the student stays, to be told (C1)
      await settle()
      expect(sent()).toEqual([[adviser.email, 'Consultation cancelled'], [s.email, 'Consultation cancelled']].sort())
      expect(mail.find((m) => m.to === s.email)!.html).toContain('We cancelled your consultation')
      expect(mail.map((m) => m.html).join()).not.toMatch(/You cancelled|The student cancelled|meet\.google/)
    }
    expect((await s.post('/consultation-slots/book', { slot: await newSlot(payload, adviser.id) })).status).toBe(200) // staff did not use up the student's tries
  })

  it('records which staff member booked, and forgets it when the student cancels or leaves (D-208)', async () => {
    const [s] = await students(payload, 1)
    const helper = await staffMember(payload, 'adviser')
    let slot = await newSlot(payload, adviser.id)
    const by = async () => (await slotRow(slot)).booked_by_staff_id
    const forge = { bookedByStaff: admin.id, booked_by_staff_id: admin.id, staff: admin.id }
    const bookFor = () => helper.post('/consultation-slots/book-for', { slot, student: s.id, ...forge })
    expect((await bookFor()).status).toBe(200)
    expect(await by()).toBe(helper.id) // the signed-in one, whatever the body says
    // Students are not told who, on any route of theirs.
    const own = [await api('GET', '/consultation-slots/mine', undefined, { cookie: s.cookie }), await api('GET', '/consultation-slots/free', undefined, { cookie: s.cookie })]
    for (const { text } of own) expect(text).not.toMatch(new RegExp(`${helper.id}|[sS]taff`))

    const other = await newStaff(payload, 'adviser')
    expect((await admin.post('/consultation-slots/reassign', { slot, adviser: other.id, meetLink: NEW() })).status).toBe(200)
    expect(await by()).toBe(helper.id)

    expect((await s.post('/consultation-slots/cancel', { slot })).status).toBe(200)
    expect(await by()).toBeNull()
    slot = await newSlot(payload, other.id)
    expect((await s.post('/consultation-slots/book', { slot, ...forge })).status).toBe(200)
    expect(await by()).toBeNull() // the student did it

    expect((await helper.post('/consultation-slots/cancel-for', { slot, student: s.id })).status).toBe(200)
    slot = await newSlot(payload, other.id)
    expect((await bookFor()).status).toBe(200)
    expect((await helper.post('/consultation-slots/cancel-for', { slot, student: s.id })).status).toBe(200)
    expect(await by()).toBe(helper.id) // the student's download says who booked it
    const byIec = slot
    slot = await newSlot(payload, other.id)
    expect((await bookFor()).status).toBe(200)
    const past = await newSlot(payload, adviser.id, `now() - interval '10 minutes'`, s.id) // still running
    await q('UPDATE consultation_slots SET booked_by_staff_id = $2 WHERE id = $1', [past, helper.id])
    mail.length = 0
    expect(await deletePerson(payload, s.id)).toBe(true)
    expect(sent()).toEqual([[other.email, 'Consultation cancelled']]) // not about the one that has started
    for (const id of [slot, past, byIec]) expect(await slotRow(id)).toMatchObject({ booked_by_id: null, booked_by_staff_id: null, booked_at: expect.any(Date) })
  })

  it.each(['cancel-for', 'withdraw'])('C1: a booking that IEC ended by %s is said until the student books again or its time has passed', async (way) => {
    const [s, other] = await students(payload, 2)
    const drizzle = payload.db.drizzle
    const says = async (who = s.id) => (await studentTimes(drizzle, who)).cancelled
    const make = async () => {
      const slot = await newSlot(payload, adviser.id)
      expect((await s.post('/consultation-slots/book', { slot })).status).toBe(200)
      return slot
    }
    const end = async (slot: string) => expect((await admin.post(`/consultation-slots/${way}`, { slot, student: s.id })).status).toBe(200)
    const mine = await make()
    expect((await s.post('/consultation-slots/cancel', { slot: mine })).status).toBe(200)
    expect(await says()).toBeUndefined() // the student did it

    const first = await make()
    await end(first)
    const { starts_at } = await slotRow(first)
    expect(await says()).toBe(starts_at.toISOString())
    expect(await says(other.id)).toBeUndefined()
    // The page that was still open.
    const late = await s.post('/consultation-slots/cancel', { slot: first })
    expect([late.status, late.text]).toEqual([409, expect.stringMatching(/IEC cancelled your consultation of .* Please book another\./)])
    const stranger = await other.post('/consultation-slots/cancel', { slot: first })
    expect([stranger.status, stranger.text]).toEqual([409, expect.not.stringContaining('IEC cancelled')])

    const second = await make()
    expect(await says()).toBeUndefined()
    expect((await s.post('/consultation-slots/cancel', { slot: second })).status).toBe(200)
    expect(await says()).toBeUndefined() // the old news does not come back
    const third = await make()
    await end(third)
    expect(await says()).toBe((await slotRow(third)).starts_at.toISOString())
    await q(`UPDATE consultation_slots SET starts_at = now() - interval '1 minute' WHERE id = $1`, [third])
    expect(await says()).toBeUndefined()
    // The link is still remembered, and the time is not free again.
    expect((await admin.post('/consultation-slots/open', { date: '2035-08-01', start: '10:00', end: '10:30', meetLink: MEET })).status).toBe(400)
    expect(await bookSlot(drizzle, other.id, first).catch((e: Error) => e.message)).toMatch(/just taken/)
  })

  it('refuses control characters in the email address', async () => {
    const slot = await newSlot(payload, adviser.id)
    for (const email of ['a\u0000b@test.invalid', 'a\nb@test.invalid', 'a\u007fb@test.invalid']) expect((await adviser.post('/consultation-slots/book-for', { slot, email })).status, JSON.stringify(email)).toBe(400)
  })

  it('only for a confirmed student: a company, an unconfirmed, a deleted and an unknown one all get the same answer', async () => {
    const slot = await newSlot(payload, adviser.id)
    const [gone] = await students(payload, 1)
    await deletePerson(payload, gone.id)
    const people = [await newAccount(payload, { kind: 'company' }), await newAccount(payload, { _verified: false }), gone, { id: crypto.randomUUID(), email: 'nobody@test.invalid' }, { id: admin.id, email: admin.email }]
    const answers = []
    for (const { id, email } of people) for (const whom of [{ student: String(id) }, { email }]) answers.push(await adviser.post('/consultation-slots/book-for', { slot, ...whom }))
    expect(answers[0]).toMatchObject({ status: 404, body: { errors: [{ message: expect.stringContaining('No confirmed student account') }] } })
    for (const answer of answers) expect(answer).toEqual(answers[0])
    expect((await slotRow(slot)).booked_by_id).toBeNull()
    const [s] = await students(payload, 1)
    for (const whom of [{}, { email: '' }, { email: 5 }, { email: ['a'] }, { student: 'x' }, { student: null }, { student: s.id, email: s.email }]) {
      expect((await adviser.post('/consultation-slots/book-for', { slot, ...whom })).status, JSON.stringify(whom)).toBe(400)
    }
    await settle()
    expect(mail).toEqual([])
  })

  it('the student and staff at the same moment: one booking', async () => {
    const [s] = await students(payload, 1)
    for (let round = 0; round < 4; round++) {
      const slots = [await newSlot(payload, adviser.id), await newSlot(payload, admin.id)]
      const answers = await Promise.all([s.post('/consultation-slots/book', { slot: slots[0] }), adviser.post('/consultation-slots/book-for', { slot: slots[1], student: s.id }), admin.post('/consultation-slots/book-for', { slot: slots[1], email: s.email })])
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409])
      expect(await q('SELECT 1 FROM consultation_slots WHERE booked_by_id = $1', [s.id])).toHaveLength(1)
      await q('DELETE FROM consultation_slots WHERE id = ANY($1)', [slots])
    }
  })

  it('keeps the student\'s limits: one to come, closed 2 hours before, cancelled until the start', async () => {
    const [s, other] = await students(payload, 2)
    const book = (slot: string) => adviser.post('/consultation-slots/book-for', { slot, student: s.id })
    const cancel = async (slot: string, student = s.id) => (await adviser.post('/consultation-slots/cancel-for', { slot, student })).status
    const [near, far, next] = [await newSlot(payload, adviser.id, `now() + interval '119 minutes'`), await newSlot(payload, adviser.id, `now() + interval '122 minutes'`), await newSlot(payload, adviser.id)]
    expect((await book(near)).status).toBe(409)
    expect((await book(far)).status).toBe(200)
    expect(await book(next)).toMatchObject({ status: 409, body: { errors: [{ message: expect.stringContaining('This student already has') }] } })
    expect(await cancel(far, other.id)).toBe(409) // someone else has it by now: the page was old
    expect((await slotRow(far)).booked_by_id).toBe(s.id)
    await q(`UPDATE consultation_slots SET starts_at = now() - interval '1 second' WHERE id = $1`, [far])
    expect(await cancel(far)).toBe(409)
    await q(`UPDATE consultation_slots SET starts_at = now() + interval '1 minute' WHERE id = $1`, [far])
    expect(await cancel(far)).toBe(200)
    for (const id of ['x', null]) expect((await adviser.post('/consultation-slots/cancel-for', { slot: far, student: id })).status).toBe(400)

    // The exact moment, as for the student.
    const START = '2035-05-01T12:00:00.000Z'
    const exact = await newSlot(payload, adviser.id, `'${START}'`)
    const at = (ms: number) => payload.db.drizzle.transaction((tx) => bookSlot(tx, s.id, exact, sql`${new Date(Date.parse(START) - ms).toISOString()}::timestamptz`, adviser.id)).then(() => true, () => false)
    expect([await at(7_200_000), await at(7_200_001)]).toEqual([false, true])
  })

  it('one staff member tries 30 an hour at most, so addresses cannot be tested in bulk; cancelling goes on', async () => {
    const [s] = await students(payload, 1)
    const slot = await newSlot(payload, adviser.id, undefined, s.id)
    for (let i = 0; i < 30; i++) expect((await adviser.post('/consultation-slots/book-for', { slot, email: `nobody-${i}@test.invalid` })).status).toBe(404)
    expect((await adviser.post('/consultation-slots/book-for', { slot, email: s.email })).status).toBe(429)
    expect((await adviser.post('/consultation-slots/cancel-for', { slot, student: s.id })).status).toBe(200)
  })
})

describe('withdrawing and giving to another Adviser', () => {
  it('sets cancelled_at, keeps the row, and emails the student once', async () => {
    const [s] = await students(payload, 1)
    const slot = await newSlot(payload, adviser.id, undefined, s.id)
    expect((await adviser.post('/consultation-slots/withdraw', { slot })).status).toBe(200)
    expect((await adviser.post('/consultation-slots/withdraw', { slot })).status).toBe(409)
    await settle()
    expect(sent()).toEqual([[s.email, 'Consultation cancelled by us']])
    expect((await slotRow(slot)).cancelled_at).toBeTruthy()
    const { json } = await api('GET', '/consultation-slots/mine', undefined, { cookie: s.cookie })
    expect(json.bookings).toEqual([])
    expect((await s.post('/consultation-slots/cancel', { slot })).status).toBe(409)
  })

  it('an Adviser withdraws only their own; an Admin any, and then the Adviser is told too', async () => {
    const [s] = await students(payload, 1)
    const other = await staffMember(payload, 'adviser')
    const slot = await newSlot(payload, adviser.id, undefined, s.id)
    expect((await other.post('/consultation-slots/withdraw', { slot })).status).toBe(409)
    expect((await slotRow(slot)).cancelled_at).toBeNull()
    expect((await admin.post('/consultation-slots/withdraw', { slot })).status).toBe(200)
    await settle()
    expect(sent()).toEqual([[adviser.email, 'Consultation cancelled by us'], [s.email, 'Consultation cancelled by us']].sort())
    for (const m of mail) expect(String(m.html).includes('with a new Google Meet link'), String(m.to)).toBe(m.to === adviser.email)
    const started = await newSlot(payload, adviser.id, `now() - interval '1 minute'`)
    expect((await adviser.post('/consultation-slots/withdraw', { slot: started })).status).toBe(409)
  })

  it('a time withdrawn just before is not given away, nor one that has started', async () => {
    const other = await newStaff(payload, 'adviser')
    const slot = await newSlot(payload, adviser.id)
    const c = await payload.db.pool.connect()
    let pending
    try {
      await c.query('BEGIN')
      await c.query('UPDATE consultation_slots SET cancelled_at = now() WHERE id = $1', [slot])
      pending = admin.post('/consultation-slots/reassign', { slot, adviser: other.id })
      await vi.waitFor(async () => expect(await q(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).toHaveLength(1))
      await c.query('COMMIT')
    } finally {
      c.release()
    }
    expect((await pending).status).toBe(409)
    const started = await newSlot(payload, adviser.id, `now() - interval '1 minute'`)
    expect((await admin.post('/consultation-slots/reassign', { slot: started, adviser: other.id })).status).toBe(409)
    for (const id of [slot, started]) expect((await slotRow(id)).adviser_id).toBe(adviser.id)
  })

  it('an Admin gives a booked time to another active Adviser who is free then', async () => {
    const [s] = await students(payload, 1)
    const [other, editor] = [await newStaff(payload, 'adviser'), await newStaff(payload, 'editor')]
    const AT = `'2035-05-02T12:00:00Z'`
    const slot = await newSlot(payload, adviser.id, AT, s.id)
    const give = async (body: object) => (await admin.post('/consultation-slots/reassign', { slot, ...body })).status
    expect((await adviser.post('/consultation-slots/reassign', { slot, adviser: other.id })).status).toBe(403)
    expect(await give({ adviser: editor.id })).toBe(400)
    expect(await give({ adviser: crypto.randomUUID() })).toBe(400)
    expect(await give({ adviser: other.id, meetLink: 'https://evil.test.invalid' })).toBe(400)
    const clash = await newSlot(payload, other.id, `'2035-05-02T11:45:00Z'`)
    expect(await give({ adviser: other.id, meetLink: NEW() })).toBe(409)
    await q('DELETE FROM consultation_slots WHERE id = $1', [clash])
    expect(await give({ adviser: other.id, meetLink: 'https://meet.google.com/new-link-xyz' })).toBe(200)
    expect(await slotRow(slot)).toMatchObject({ adviser_id: other.id, booked_by_id: s.id, meet_link: 'https://meet.google.com/new-link-xyz' })
    await settle()
    expect(sent()).toEqual([[other.email, 'Consultation booked'], [s.email, 'Your consultation has changed']].sort())
    expect(await give({ adviser: other.id, meetLink: '' })).toBe(200) // an empty field keeps the link
    expect((await slotRow(slot)).meet_link).toBe('https://meet.google.com/new-link-xyz')
  })
})

describe('a Meet link that a student has had (M2, M3, M6)', () => {
  const day = (n: number) => `now() + interval '${n} days'`
  const cancelled = async (link: string, by = adviser) => {
    const [s] = await students(payload, 1)
    const slot = await newSlot(payload, by.id, undefined, s.id, link)
    expect((await s.post('/consultation-slots/cancel', { slot })).status).toBe(200)
  }
  const message = (res: { body: { errors?: { message: string }[] } }) => res.body.errors?.[0].message

  it('is not opened again, whoever cancelled, whosever time it was, and however the link is typed', async () => {
    const [byStudent, byStaff, byAdviser, byDelete] = [1, 2, 3, 4].map(newMeet)
    await cancelled(byStudent)
    const [a, b, c] = await students(payload, 3)
    const slots = [await newSlot(payload, adviser.id, day(2), a.id, byStaff), await newSlot(payload, adviser.id, day(3), b.id, byAdviser), await newSlot(payload, adviser.id, day(4), c.id, byDelete)]
    expect((await admin.post('/consultation-slots/cancel-for', { slot: slots[0], student: a.id })).status).toBe(200)
    expect((await adviser.post('/consultation-slots/withdraw', { slot: slots[1] })).status).toBe(200)
    expect(await deletePerson(payload, c.id)).toBe(true)
    for (const by of [adviser, admin]) {
      for (const link of [byStudent, byStaff, byAdviser, byDelete, `${byStudent}?authuser=1#x`, ` ${byStudent.replace(/[a-z]{3}-/, (c) => c.toUpperCase())} `, `https://meet.google.com/${byStudent.slice(24).replaceAll('-', '')}`]) {
        const res = await by.post('/consultation-slots/open', { ...BLOCK, meetLink: link })
        expect(res.status, link).toBe(400)
        expect(message(res)).toContain('new Google Meet link')
      }
      expect(await q('SELECT 1 FROM consultation_slots WHERE adviser_id = $1 AND cancelled_at IS NULL', [by.id])).toEqual([])
      expect((await by.post('/consultation-slots/open', { ...BLOCK, meetLink: NEW() })).status).toBe(200)
    }
  })

  it('stays refused after its Adviser has left', async () => {
    const link = NEW()
    await cancelled(link)
    expect((await admin.browser.send('PATCH', `/users/${adviser.id}`, { deactivatedAt: '2001-01-01T00:00:00.000Z' })).status).toBe(200)
    expect((await admin.post('/consultation-slots/open', { ...BLOCK, meetLink: link })).status).toBe(400)
  })

  it('the same moment can be opened again with a new link', async () => {
    const [s] = await students(payload, 1)
    expect((await adviser.post('/consultation-slots/open', BLOCK)).status).toBe(200)
    const [{ id: slot }] = await q('SELECT id FROM consultation_slots WHERE adviser_id = $1 ORDER BY starts_at LIMIT 1', [adviser.id])
    await s.post('/consultation-slots/book', { slot })
    await s.post('/consultation-slots/cancel', { slot })
    expect((await adviser.post('/consultation-slots/open', { ...BLOCK, end: '10:30', meetLink: NEW() })).status).toBe(200)
    await q('DELETE FROM consultation_slots WHERE adviser_id = $1', [adviser.id]) // OWN stays unused for the other tests
  })

  it('another Adviser needs a new one: none, the present one or a used one changes nothing and tells nobody', async () => {
    const [s] = await students(payload, 1)
    const other = await newStaff(payload, 'adviser')
    const [present, used] = [NEW(), NEW()]
    await cancelled(used)
    await settle()
    mail.length = 0
    const slot = await newSlot(payload, adviser.id, day(2), s.id, present)
    const before = await slotRow(slot)
    const give = (body: object) => admin.post('/consultation-slots/reassign', { slot, adviser: other.id, ...body })
    for (const body of [{}, { meetLink: '' }, { meetLink: null }, { meetLink: present }, { meetLink: `${present}?a=1` }, { meetLink: present.replace(/[a-z]{3}-/, (c) => c.toUpperCase()) }, { meetLink: used }, { meetLink: [NEW()] }]) {
      expect((await give(body)).status, JSON.stringify(body)).toBe(400)
    }
    expect(await slotRow(slot)).toEqual(before)
    await settle()
    expect(mail).toEqual([])
    expect((await give({ adviser: adviser.id, meetLink: used })).status).toBe(400) // not for the same Adviser either
    expect(await slotRow(slot)).toEqual(before)
  })

  it('the student is told when the Adviser or the link changes, and only then, without the link or a name (M4)', async () => {
    const [s] = await students(payload, 1)
    const name = `Other ${crypto.randomUUID().slice(0, 8)}`
    const other = await newStaff(payload, 'adviser')
    await q('UPDATE users SET name = $2 WHERE id = $1', [other.id, name])
    const slot = await newSlot(payload, adviser.id, day(2), s.id, NEW())
    const link = NEW()
    const give = async (body: object, id = slot) => {
      mail.length = 0
      expect((await admin.post('/consultation-slots/reassign', { slot: id, ...body })).status).toBe(200)
      expect(mail).toEqual([]) // only once the answer is out
      await settle()
      return sent()
    }
    const toStudent = [s.email, 'Your consultation has changed']
    expect(await give({ adviser: adviser.id, meetLink: link })).toEqual([toStudent])
    expect(mail[0].html).toMatch(/\(the time in Dublin\)/)
    expect(mail[0].html).toContain('/account/sign-in')
    expect(await give({ adviser: adviser.id })).toEqual([])
    expect(await give({ adviser: adviser.id, meetLink: link })).toEqual([])
    expect(await give({ adviser: other.id, meetLink: NEW() })).toEqual([toStudent, [other.email, 'Consultation booked']].sort())
    expect(mail.map((m) => m.html).join()).not.toContain('meet.google')
    expect(mail.find((m) => m.to === s.email)!.html).not.toMatch(new RegExp(`${name}|${other.email}|${adviser.email}`))
    expect(await give({ adviser: other.id, meetLink: NEW() }, await newSlot(payload, adviser.id, day(5)))).toEqual([]) // nobody booked it
  })

  it('two Admins giving one time away with one link at once: the second is refused', async () => {
    const boss = await staffMember(payload, 'admin')
    for (let i = 0; i < 4; i++) {
      const [slot, link] = [await newSlot(payload, adviser.id, day(2 + i)), NEW()]
      const targets = [await newStaff(payload, 'adviser'), await newStaff(payload, 'adviser')]
      const answers = await Promise.all([admin, boss].map((by, n) => by.post('/consultation-slots/reassign', { slot, adviser: targets[n].id, meetLink: link })))
      expect(answers.map((a) => a.status).sort()).toEqual([200, 400])
      expect(await slotRow(slot)).toMatchObject({ adviser_id: targets[answers.findIndex((a) => a.status === 200)].id, meet_link: link })
    }
  })

  it('a cancellation and an opening with its link at once: both end cleanly, and from then on the link is refused', async () => {
    for (let i = 0; i < 4; i++) {
      const [s] = await students(payload, 1)
      const link = NEW()
      const slot = await newSlot(payload, adviser.id, day(2), s.id, link)
      const open = (start: string, end: string) => admin.post('/consultation-slots/open', { date: `2035-04-1${i}`, start, end, meetLink: link })
      const [cancel, opened] = await Promise.all([s.post('/consultation-slots/cancel', { slot }), open('10:00', '10:30')])
      expect(cancel.status).toBe(200)
      expect([200, 400]).toContain(opened.status)
      expect((await open('12:00', '12:30')).status).toBe(400)
    }
  })

  const closed = (link: string) => q('SELECT * FROM consultation_slots WHERE meet_link = $1 AND cancelled_at IS NOT NULL', [link])
  const give = async (slot: string, to: string, meetLink: string) => (await admin.post('/consultation-slots/reassign', { slot, adviser: to, meetLink })).status
  const openWith = async (by: typeof adviser, meetLink: string, date = '2035-06-04') => (await by.post('/consultation-slots/open', { date, start: '10:00', end: '10:30', meetLink })).status

  it.each(['another Adviser', 'the same Adviser'])('a booked time that goes to %s with a new link: the old link is refused for everybody from then on', async (to) => {
    const [s] = await students(payload, 1)
    const other = await staffMember(payload, 'adviser')
    const [old, fresh] = [NEW(), NEW()]
    const slot = await newSlot(payload, adviser.id, day(2), s.id, old)
    const target = to === 'another Adviser' ? other.id : adviser.id
    expect(await give(slot, target, fresh)).toBe(200)
    const [free, booked] = [await newSlot(payload, adviser.id, day(3), null, NEW()), await newSlot(payload, other.id, day(4), (await students(payload, 1))[0].id, NEW())]
    const refused = async (openers: (typeof adviser)[]) => {
      for (const by of openers) expect(await openWith(by, old)).toBe(400)
      for (const id of [slot, booked]) for (const person of [admin, other]) expect(await give(id, person.id, old)).toBe(400)
    }
    await refused([adviser, other, admin])
    expect(await give(free, other.id, old)).toBe(400)
    // The Adviser who had it leaves: their free times go, the memory of the link stays.
    if (target === adviser.id) expect(await give(slot, other.id, NEW())).toBe(200)
    expect((await admin.browser.send('PATCH', `/users/${adviser.id}`, { deactivatedAt: '2001-01-01T00:00:00.000Z' })).status).toBe(200)
    expect(await slotRow(free)).toBeUndefined()
    await refused([other, admin])
  })

  it('a time nobody booked, or one that keeps its link, leaves no closed row, and the old link of the first works again', async () => {
    const [s] = await students(payload, 1)
    const other = await newStaff(payload, 'adviser')
    const [old, kept] = [NEW(), NEW()]
    expect(await give(await newSlot(payload, adviser.id, day(2), null, old), other.id, NEW())).toBe(200)
    expect(await give(await newSlot(payload, adviser.id, day(3), s.id, kept), adviser.id, kept)).toBe(200)
    for (const link of [old, kept]) expect(await closed(link)).toEqual([])
    expect(await openWith(adviser, old)).toBe(200)
  })

  it('is refused from the start of a meeting with it, also after the student and the Adviser have left; times already open keep it', async () => {
    const [s, later] = await students(payload, 2)
    const other = await staffMember(payload, 'adviser')
    const [link, unused] = [NEW(), NEW()]
    const slot = await newSlot(payload, adviser.id, day(1), s.id, link)
    const booked = await newSlot(payload, other.id, day(2), (await students(payload, 1))[0].id, NEW())
    await newSlot(payload, adviser.id, day(-3), null, unused)
    expect(await openWith(adviser, link)).toBe(200) // the meeting is still to come
    const [{ id: open }] = await q(`SELECT id FROM consultation_slots WHERE adviser_id = $1 AND starts_at > now() + interval '1 year'`, [adviser.id])

    const refused = async (openers: (typeof adviser)[]) => {
      for (const by of openers) {
        for (const typed of [link, `${link.replace('/new', '/NEW')}?authuser=1`]) {
          const res = await by.post('/consultation-slots/open', { ...BLOCK, meetLink: typed })
          expect([res.status, message(res)]).toEqual([400, expect.stringContaining('earlier meeting')])
        }
      }
      for (const person of [other, admin]) expect(await give(booked, person.id, link)).toBe(400)
    }
    for (const start of ["now() - interval '1 minute'", day(-365)]) {
      await q(`UPDATE consultation_slots SET starts_at = ${start} WHERE id = $1`, [slot])
      await refused([adviser, other, admin])
    }
    // The rest of its block goes on (D-196): it can be booked, and saved again with the link it has.
    expect((await later.post('/consultation-slots/book', { slot: open })).status).toBe(200)
    expect(await give(open, adviser.id, link)).toBe(200)
    expect(await openWith(adviser, unused, '2035-06-05')).toBe(200) // that time went by with no student

    expect(await deletePerson(payload, s.id)).toBe(true)
    expect(await give(open, other.id, NEW())).toBe(200)
    await q('DELETE FROM consultation_slots WHERE meet_link = $1 AND id <> $2', [link, slot]) // the closed row of the line above: only the past meeting is left
    expect((await admin.browser.send('PATCH', `/users/${adviser.id}`, { deactivatedAt: '2001-01-01T00:00:00.000Z' })).status).toBe(200)
    await refused([other, admin])
  })

  it('a refused or failed change leaves no closed row', async () => {
    const [s] = await students(payload, 1)
    const other = await newStaff(payload, 'adviser')
    const old = NEW()
    const slot = await newSlot(payload, adviser.id, `'2035-06-05T12:00:00Z'`, s.id, old)
    const before = await slotRow(slot)
    await newSlot(payload, other.id, `'2035-06-05T12:15:00Z'`)
    expect(await give(slot, other.id, NEW())).toBe(409) // overlaps
    expect(await give(slot, other.id, old)).toBe(400)
    expect(await give(slot, crypto.randomUUID(), NEW())).toBe(400)
    expect(await closed(old)).toEqual([])
    // The last step fails: all of it is undone.
    const late = payload.db.drizzle.transaction(async (tx) => {
      await giveSlot(tx, slot, adviser.id, NEW())
      expect((await tx.execute(sql`SELECT 1 FROM consultation_slots WHERE meet_link = ${old} AND cancelled_at IS NOT NULL`)).rowCount).toBe(1)
      throw new Error('late')
    })
    await expect(late).rejects.toThrow('late')
    expect(await closed(old)).toEqual([])
    expect(await slotRow(slot)).toEqual(before)
  })

  it('two Advisers swap their booked times at the same moment: both changes work', async () => {
    const other = await staffMember(payload, 'adviser')
    for (let i = 0; i < 5; i++) {
      const [s, t] = await students(payload, 2)
      const [mine, theirs] = [await newSlot(payload, adviser.id, day(2 + i), s.id, NEW()), await newSlot(payload, other.id, day(20 + i), t.id, NEW())]
      expect(await Promise.all([give(mine, other.id, NEW()), give(theirs, adviser.id, NEW())])).toEqual([200, 200])
    }
  })

  // Somebody who changes that person holds this lock, and may be waiting for the time itself.
  it('a booked time is given away without a lock on the Adviser who had it', async () => {
    const [s] = await students(payload, 1)
    const other = await newStaff(payload, 'adviser')
    const slot = await newSlot(payload, adviser.id, day(2), s.id, NEW())
    await payload.db.drizzle.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM users WHERE id = ${adviser.id} FOR UPDATE`)
      expect(await Promise.race([give(slot, other.id, NEW()), new Promise((done) => setTimeout(done, 3000, 'it waits'))])).toBe(200)
    })
  })

  it('two changes of one booked time at once: every link the student had is remembered once, the present one is not', async () => {
    for (let i = 0; i < 4; i++) {
      const [s] = await students(payload, 1)
      const [old, ...links] = [NEW(), NEW(), NEW()]
      const targets = [await newStaff(payload, 'adviser'), await newStaff(payload, 'adviser')]
      const slot = await newSlot(payload, adviser.id, day(2 + i), s.id, old)
      expect(await Promise.all(links.map((link, n) => give(slot, targets[n].id, link)))).toEqual([200, 200])
      const now = await slotRow(slot)
      const last = links.indexOf(now.meet_link)
      expect(now.adviser_id).toBe(targets[last].id)
      expect(await closed(old)).toHaveLength(1)
      expect(await closed(links[1 - last])).toHaveLength(1)
      expect(await closed(links[last])).toEqual([])
    }
  })

  it('the booked times of one block are given away one after another with one new link', async () => {
    const other = await newStaff(payload, 'adviser')
    const [old, fresh] = [NEW(), NEW()]
    const slots = []
    for (const [i, s] of (await students(payload, 3)).entries()) slots.push(await newSlot(payload, adviser.id, `'2035-06-06T1${i}:00:00Z'`, s.id, old))
    for (const slot of slots) expect(await give(slot, other.id, fresh)).toBe(200)
    expect(await closed(old)).toHaveLength(3)
  })

  it('the closed row names nobody, is in no list, and leaves its moment open', async () => {
    const [s] = await students(payload, 1)
    const other = await newStaff(payload, 'adviser')
    const [old, fresh] = [NEW(), NEW()]
    const slot = await newSlot(payload, adviser.id, `'2035-06-04T09:00:00Z'`, s.id, old) // 10:00 in Dublin
    await q('UPDATE consultation_slots SET booked_by_staff_id = $2 WHERE id = $1', [slot, admin.id])
    const { booked_at } = await slotRow(slot)
    expect(await give(slot, other.id, fresh)).toBe(200)
    const [row] = await closed(old)
    expect(row).toMatchObject({ ...WITHDRAWN, adviser_id: null, booked_at, length_minutes: '30', starts_at: new Date('2035-06-04T09:00:00Z') })
    expect(JSON.stringify(row)).not.toMatch(new RegExp(`${s.id}|${admin.id}|${other.id}|${adviser.id}`))

    const html = renderToStaticMarkup(await ConsultationsView({ payload, user: staff(admin.id, 'admin'), searchParams: {} } as never))
    expect(html).toContain(fresh)
    expect(html).not.toContain(old)
    const get = async (path: string) => (await api('GET', path, undefined, { cookie: s.cookie })).text
    expect(await get('/consultation-slots/mine')).toContain(fresh)
    const exported = await s.post('/accounts/export', { format: 'json', currentPassword: PASSWORD })
    expect(exported.json.consultations).toHaveLength(1)
    for (const text of [await get('/consultation-slots/mine'), await get('/consultation-slots/free'), JSON.stringify(exported.json)]) {
      expect(text).not.toContain(row.id)
      expect(text).not.toContain(old)
    }
    expect((await s.post('/consultation-slots/book', { slot: row.id })).status).toBe(409)
    expect(await openWith(adviser, NEW())).toBe(200) // the same moment
  })
})

describe('staff who leave', () => {
  const off = (id: string, data: object = { deactivatedAt: '2001-01-01T00:00:00.000Z' }) => admin.browser.send('PATCH', `/users/${id}`, data)

  it.each([['switched off', undefined], ['no longer an Adviser', { role: 'editor' }]])('%s: refused while booked times remain, then the free ones go', async (_, data) => {
    const [s] = await students(payload, 1)
    const booked = await newSlot(payload, adviser.id, undefined, s.id)
    const free = await newSlot(payload, adviser.id, `now() + interval '2 days'`)
    const past = await newSlot(payload, adviser.id, `now() - interval '2 days'`, s.id)
    const refused = await off(adviser.id, data)
    expect(refused).toMatchObject({ status: 400, body: { errors: [{ message: expect.stringContaining('1 booked consultation') }] } })
    expect(await slotRow(free)).toBeTruthy() // nothing changed
    expect((await q('SELECT role, deactivated_at FROM users WHERE id = $1', [adviser.id]))[0]).toEqual({ role: 'adviser', deactivated_at: null })
    await admin.post('/consultation-slots/withdraw', { slot: booked })
    expect((await off(adviser.id, data)).status).toBe(200)
    expect(await slotRow(free)).toBeUndefined()
    expect([await slotRow(booked), await slotRow(past)].map((r) => r.booked_by_id)).toEqual([s.id, s.id]) // history stays
  })

  it('a booking or a cancellation that lands during the switch-off leaves no future slot behind', async () => {
    const [s, t] = await students(payload, 2)
    for (const start of ['booked', 'free'] as const) {
      const person = await newStaff(payload, 'adviser')
      const slot = await newSlot(payload, person.id, undefined, start === 'booked' ? s.id : null)
      const c = await payload.db.pool.connect()
      let result
      try {
        await c.query('BEGIN')
        await c.query(`UPDATE consultation_slots SET booked_by_id = $2 WHERE id = $1`, [slot, start === 'booked' ? null : t.id])
        const pending = off(person.id)
        await vi.waitFor(async () => expect(await q(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).toHaveLength(1))
        await c.query('COMMIT')
        result = await pending
      } finally {
        c.release()
      }
      expect(result.status, start).toBe(start === 'booked' ? 200 : 400)
      expect(Boolean(await slotRow(slot)), start).toBe(start === 'free')
    }
  })

  // Both lock the person first, then the time: the other way round each waited for the other, and the database ended one (40P01).
  it('an Adviser who books for a student while being switched off waits for it, and nobody gets a database error', async () => {
    const [person, [s]] = [await newStaff(payload, 'adviser'), await students(payload, 1)]
    const slot = await newSlot(payload, person.id)
    const db = payload.db.drizzle
    let booking: Promise<unknown> | undefined
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM users WHERE id = ${person.id} ORDER BY id FOR UPDATE`) // as src/staff/rules.ts
      booking = db.transaction((other) => bookSlot(other, s.id, slot, undefined, person.id))
      booking.catch(() => {})
      await vi.waitFor(async () => expect(await q(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).toHaveLength(1))
      await releaseSlots(tx, person.id)
    })
    await expect(booking).rejects.toThrow(/This time was just taken/)
    expect(await slotRow(slot)).toBeUndefined()
  })
})

describe('deleting an account', () => {
  it('withdraws future bookings, tells the Adviser, and blanks past ones without withdrawing them', async () => {
    const [s, other] = await students(payload, 2)
    const future = await newSlot(payload, adviser.id, undefined, s.id)
    const withdrawn = await newSlot(payload, adviser.id, `now() + interval '2 days'`, s.id)
    const past = await newSlot(payload, adviser.id, `now() - interval '2 days'`, s.id)
    const theirs = await newSlot(payload, adviser.id, `now() + interval '3 days'`, other.id)
    const pastByStaff = await newSlot(payload, adviser.id, `now() - interval '3 days'`, s.id)
    await q('UPDATE consultation_slots SET booked_by_staff_id = $2 WHERE id = ANY($1)', [[future, withdrawn, pastByStaff], admin.id])
    await q('UPDATE consultation_slots SET cancelled_at = now() WHERE id = $1', [withdrawn])
    expect(await deletePerson(payload, s.id)).toBe(true)
    expect(sent()).toEqual([[adviser.email, 'Consultation cancelled']])
    for (const id of [future, withdrawn]) expect(await slotRow(id)).toMatchObject(WITHDRAWN)
    for (const id of [past, pastByStaff]) expect(await slotRow(id)).toMatchObject({ ...WITHDRAWN, cancelled_at: null })
    expect((await slotRow(theirs)).booked_by_id).toBe(other.id)
    expect((await other.post('/consultation-slots/cancel', { slot: theirs })).status).toBe(200)
    expect((await other.post('/consultation-slots/book', { slot: future })).status).toBe(409)
  })

  it('a failing email does not bring the account back or fail the delete', async () => {
    const [s] = await students(payload, 1)
    await newSlot(payload, adviser.id, undefined, s.id)
    const broken = vi.spyOn(payload, 'sendEmail').mockRejectedValue(new Error('down'))
    expect(await deletePerson(payload, s.id)).toBe(true)
    expect(broken).toHaveBeenCalledOnce()
    broken.mockRestore()
    expect(await q('SELECT 1 FROM accounts WHERE id = $1', [s.id])).toEqual([])
  })
})

describe('the staff page', () => {
  it('says that a cancelled time closes and needs a new link (M5)', async () => {
    const [s] = await students(payload, 1)
    await newSlot(payload, adviser.id, undefined, s.id)
    const html = await page(staff(admin.id, 'admin'))
    expect(html).toContain('open it again with a new Meet link')
    expect(html).toContain('Make a new link for each block')
    expect(html).toContain('New Google Meet link (always needed for another Adviser')
    expect(html).not.toMatch(/frees the time|empty keeps the present one\)/)
  })

  const page = async (user: unknown, searchParams: object = {}) => renderToStaticMarkup(await ConsultationsView({ payload, user, searchParams } as never))

  it('offers booking for a student where it can work, and for one already chosen in a thread', async () => {
    const s = await signedIn(payload, { name: '<b>Chosen</b>' })
    const hidden = await newAccount(payload, { _verified: false, name: 'Unconfirmed Person' })
    const me = staff(adviser.id, 'adviser')
    await q('DELETE FROM consultation_slots WHERE starts_at > now()')
    await newSlot(payload, adviser.id, `now() + interval '1 hour'`) // too late to book
    expect(await page(me)).not.toContain('Book for')
    await newSlot(payload, admin.id)
    const plain = await page(me)
    expect(plain).toContain('type="email"')
    expect(plain).not.toContain(s.email)
    const chosen = await page(me, { student: s.id })
    expect(chosen).toContain('&lt;b&gt;Chosen&lt;/b&gt;')
    expect(chosen).toContain(s.email)
    expect(chosen).toContain('Book for this student')
    expect(chosen).not.toContain('type="email"')
    for (const student of [hidden.id, crypto.randomUUID(), 'x', ['a']]) {
      const html = await page(me, { student })
      expect(html).not.toContain('Unconfirmed Person')
      expect(html).toContain('type="email"')
    }
    await q(`INSERT INTO consultation_slots (adviser_id, starts_at, meet_link) SELECT $1, now() + g * interval '1 day', 'x' FROM generate_series(1, 200) g`, [adviser.id])
    expect(await page(me, { student: s.id })).toContain(`&amp;student=${s.id}"`) // "Later times" keeps the student
    await q('DELETE FROM consultation_slots WHERE adviser_id = ANY($1)', [[adviser.id, admin.id]])
  })

  it('"Later times" never leads to an empty page', async () => {
    const me = staff(adviser.id, 'adviser')
    await q(`DELETE FROM consultation_slots WHERE starts_at > now() - interval '1 hour'`)
    const add = (from: number, to: number) => q(`INSERT INTO consultation_slots (adviser_id, starts_at, meet_link) SELECT $1, now() + g * interval '1 hour', 'x' FROM generate_series($2::int, $3::int) g`, [adviser.id, from, to])
    await add(1, 200)
    expect(await page(me)).not.toContain('Later times')
    await add(201, 201)
    const html = await page(me)
    expect(html).toContain('Later times')
    const last = await page(me, { from: decodeURIComponent(html.match(/\?from=([^"&]+)"/)![1]) })
    expect(last.match(/<h4>/g)).toHaveLength(1)
    expect(last).not.toContain('Later times')
    await q('DELETE FROM consultation_slots WHERE adviser_id = $1', [adviser.id])
  })

  it('names the staff member who booked for a student, also after they left', async () => {
    const [byStaff, bySelf] = await students(payload, 2)
    const helper = await staffMember(payload, 'adviser')
    const name = `Helper ${crypto.randomUUID().slice(0, 8)}`
    await q('UPDATE users SET name = $2 WHERE id = $1', [helper.id, name])
    const slots = [await newSlot(payload, adviser.id), await newSlot(payload, admin.id)]
    expect((await helper.post('/consultation-slots/book-for', { slot: slots[0], student: byStaff.id })).status).toBe(200)
    expect((await bySelf.post('/consultation-slots/book', { slot: slots[1] })).status).toBe(200)
    expect((await admin.browser.send('PATCH', `/users/${helper.id}`, { deactivatedAt: '2001-01-01T00:00:00.000Z' })).status).toBe(200)
    for (const user of [staff(adviser.id, 'adviser'), staff(admin.id, 'admin')]) {
      const items = (await page(user)).split('<li>')
      expect(items.find((i) => i.includes(byStaff.email))).toContain(`Booked by ${name}`)
      expect(items.find((i) => i.includes(bySelf.email))).not.toContain('Booked by')
    }
  })

  it('a booking behind hundreds of free times is there and can be withdrawn, and the free ones come in pages', async () => {
    const [s] = await students(payload, 1)
    const me = staff(adviser.id, 'adviser')
    // 540 free times, three at each moment, so that a page of 200 would end inside one.
    const third = await newStaff(payload, 'adviser')
    await q(`INSERT INTO consultation_slots (adviser_id, starts_at, meet_link) SELECT a, date_trunc('hour', now()) + (g + 1) * interval '30 minutes' + interval '1 hour', 'https://meet.google.com/free-' || g || '-' || left(a::text, 8) FROM generate_series(1, 180) g, unnest($1::uuid[]) a`, [[adviser.id, admin.id, third.id]])
    const booked = await newSlot(payload, adviser.id, `now() + interval '16 days'`, s.id)
    const bossPage = (search: object) => page(staff(admin.id, 'admin'), search)
    expect(await page(me)).toContain(s.email)
    const seen: string[] = []
    let search = {}
    for (let i = 0; i < 10; i++) {
      const html = await bossPage(search)
      expect(html).toContain(s.email) // on every page
      seen.push(...[...html.matchAll(/href="https:\/\/meet.google.com\/(free-[^"]+)"/g)].map((m) => m[1]))
      expect(html.includes('First times')).toBe(i > 0)
      const from = html.match(/\?from=([^"&]+)"/)?.[1]
      if (!from) break
      search = { from: decodeURIComponent(from) }
    }
    expect(seen).toHaveLength(540) // none lost at the edge of a page
    expect(new Set(seen).size).toBe(540)
    expect((await admin.browser.send('PATCH', `/users/${adviser.id}`, { deactivatedAt: '2001-01-01T00:00:00.000Z' })).body).toMatchObject({ errors: [{ message: expect.stringMatching(/1 booked consultation\..*Consultations/) }] })
    expect((await adviser.post('/consultation-slots/withdraw', { slot: booked })).status).toBe(200)
    for (const from of ['x', ['a'], '2999-01-01T00:00:00.000Z']) expect(await page(me, { from })).toContain('<h1')
    await q('DELETE FROM consultation_slots WHERE adviser_id = ANY($1)', [[adviser.id, admin.id, third.id]])
  })

  it('shows every booking to every Adviser, and the Meet link to its own Adviser and to Admins', async () => {
    const s = await signedIn(payload, { name: '<script>alert(1)</script>' })
    const link = `https://meet.google.com/own-${crypto.randomUUID().slice(0, 8)}`
    await newSlot(payload, adviser.id, undefined, s.id, link)
    const [own, other, boss] = [await page(staff(adviser.id, 'adviser')), await page(staff(admin.id, 'adviser')), await page(staff(admin.id, 'admin'))]
    for (const html of [own, other, boss]) {
      expect(html).toContain(s.email)
      expect(html).toContain('&lt;script&gt;alert(1)')
      expect(html).not.toContain('<script')
    }
    expect([own, other, boss].map((html) => html.includes(link))).toEqual([true, false, true])
    expect([own, other, boss].map((html) => html.includes('Give to another Adviser'))).toEqual([false, false, true])
  })
})
