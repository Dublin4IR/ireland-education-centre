import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { api, fakeMail, newAccount, settle, waiting } from './accounts.helpers'
import { newStaff, payloadInstance, staff } from './helpers'
import { MEET, newSlot, staffMember, students } from './portal.helpers'
// After the helpers: they load the app's config, which the mock of next/headers below needs first.
import { deletePerson } from '../src/accounts/deletePerson'
import { ConsultationsView } from '../src/components/ConsultationsView'
import { bookSlot, cancelBooking } from '../src/consultations/slots'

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
const sent = () => mail.map((m) => [m.to, m.subject]).sort()
const BLOCK = { date: '2035-03-25', start: '10:00', end: '11:40', meetLink: `${MEET}?authuser=1` } // the day the clocks change

describe('opening a block', () => {
  it('makes one slot per 30 minutes for the signed-in Adviser, whatever else the body says', async () => {
    const res = await adviser.post('/consultation-slots/open', { ...BLOCK, adviser: admin.id, adviser_id: admin.id, bookedBy: admin.id, bookedByStaff: admin.id })
    expect(res).toEqual({ status: 200, body: { message: '3 times opened.' } })
    const rows = await q('SELECT starts_at, length_minutes::int, meet_link, booked_by_id, booked_by_staff_id, cancelled_at FROM consultation_slots WHERE adviser_id = $1 ORDER BY starts_at', [adviser.id])
    expect(rows.map((r) => r.starts_at.toISOString())).toEqual(['2035-03-25T09:00:00.000Z', '2035-03-25T09:30:00.000Z', '2035-03-25T10:00:00.000Z'])
    expect(rows[0]).toMatchObject({ length_minutes: 30, meet_link: MEET, booked_by_id: null, booked_by_staff_id: null, cancelled_at: null })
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

  it('a withdrawn time can be opened again', async () => {
    await adviser.post('/consultation-slots/open', BLOCK)
    for (const { id } of await q('SELECT id FROM consultation_slots WHERE adviser_id = $1', [adviser.id])) expect((await adviser.post('/consultation-slots/withdraw', { slot: id })).status).toBe(200)
    expect((await adviser.post('/consultation-slots/open', BLOCK)).status).toBe(200)
  })
})

describe('booking and cancelling', () => {
  it('books, shows the link to the student, emails both the time without the link, and cancelling frees the slot', async () => {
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
    expect(await slotRow(slot)).toMatchObject({ booked_by_id: null, booked_at: null, cancelled_at: null })
    await settle()
    expect(sent()).toEqual([[adviser.email, 'Consultation cancelled'], [s.email, 'Consultation cancelled']].sort())
    expect(await mine()).toEqual([])
    expect((await next.post('/consultation-slots/book', { slot })).status).toBe(200)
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
    const slot = await newSlot(payload, adviser.id)
    const status = async (action: 'book' | 'cancel') => (await s.post(`/consultation-slots/${action}`, { slot })).status
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 10 && i === 4; j++) expect(await status('cancel')).toBe(409) // nothing to cancel: these must not count either
      expect(await status('book')).toBe(200)
      if (i < 4) expect(await status('cancel')).toBe(200)
    }
    expect(await status('book')).toBe(429)
    expect(await status('cancel')).toBe(200)
    expect(await status('book')).toBe(429)
    await settle()
    expect(mail).toHaveLength(20)
  })
})

describe('staff book and cancel for a student', () => {
  it('by email or by id, in any Adviser\'s time: both get an email that fits, and the student has it like their own', async () => {
    const [s] = await students(payload, 1)
    const helper = await staffMember(payload, 'adviser')
    const slot = await newSlot(payload, adviser.id)
    for (const [by, whom] of [[helper, { email: ` ${s.email.toUpperCase()} ` }], [admin, { student: s.id }]] as const) {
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
      expect(await slotRow(slot)).toMatchObject({ booked_by_id: null, booked_at: null, cancelled_at: null })
      await settle()
      expect(sent()).toEqual([[adviser.email, 'Consultation cancelled'], [s.email, 'Consultation cancelled']].sort())
      expect(mail.find((m) => m.to === s.email)!.html).toContain('We cancelled your consultation')
      expect(mail.map((m) => m.html).join()).not.toMatch(/You cancelled|The student cancelled|meet\.google/)
    }
    expect((await s.post('/consultation-slots/book', { slot })).status).toBe(200) // free again, and staff did not use up the student's tries
  })

  it('records which staff member booked, and forgets it when the time is free again (D-208)', async () => {
    const [s] = await students(payload, 1)
    const helper = await staffMember(payload, 'adviser')
    const slot = await newSlot(payload, adviser.id)
    const by = async () => (await slotRow(slot)).booked_by_staff_id
    const forge = { bookedByStaff: admin.id, booked_by_staff_id: admin.id, staff: admin.id }
    const bookFor = () => helper.post('/consultation-slots/book-for', { slot, student: s.id, ...forge })
    expect((await bookFor()).status).toBe(200)
    expect(await by()).toBe(helper.id) // the signed-in one, whatever the body says
    // Students are not told who, on any route of theirs.
    const own = [await api('GET', '/consultation-slots/mine', undefined, { cookie: s.cookie }), await api('GET', '/consultation-slots/free', undefined, { cookie: s.cookie })]
    for (const { text } of own) expect(text).not.toMatch(new RegExp(`${helper.id}|[sS]taff`))

    const other = await newStaff(payload, 'adviser')
    expect((await admin.post('/consultation-slots/reassign', { slot, adviser: other.id })).status).toBe(200)
    expect(await by()).toBe(helper.id)

    expect((await s.post('/consultation-slots/cancel', { slot })).status).toBe(200)
    expect(await by()).toBeNull()
    expect((await s.post('/consultation-slots/book', { slot, ...forge })).status).toBe(200)
    expect(await by()).toBeNull() // the student did it

    expect((await helper.post('/consultation-slots/cancel-for', { slot, student: s.id })).status).toBe(200)
    expect((await bookFor()).status).toBe(200)
    expect((await helper.post('/consultation-slots/cancel-for', { slot, student: s.id })).status).toBe(200)
    expect(await by()).toBeNull()
    expect((await bookFor()).status).toBe(200)
    const past = await newSlot(payload, adviser.id, `now() - interval '10 minutes'`, s.id) // still running
    await q('UPDATE consultation_slots SET booked_by_staff_id = $2 WHERE id = $1', [past, helper.id])
    mail.length = 0
    expect(await deletePerson(payload, s.id)).toBe(true)
    expect(sent()).toEqual([[other.email, 'Consultation cancelled']]) // not about the one that has started
    for (const id of [slot, past]) expect(await slotRow(id)).toMatchObject({ booked_by_id: null, booked_by_staff_id: null })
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
    expect(await give({ adviser: other.id })).toBe(409)
    await q('DELETE FROM consultation_slots WHERE id = $1', [clash])
    expect(await give({ adviser: other.id, meetLink: 'https://meet.google.com/new-link-xyz' })).toBe(200)
    expect(await slotRow(slot)).toMatchObject({ adviser_id: other.id, booked_by_id: s.id, meet_link: 'https://meet.google.com/new-link-xyz' })
    await settle()
    expect(sent()).toEqual([[other.email, 'Consultation booked']])
    expect(await give({ adviser: other.id, meetLink: '' })).toBe(200) // an empty field keeps the link
    expect((await slotRow(slot)).meet_link).toBe('https://meet.google.com/new-link-xyz')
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
})

describe('deleting an account', () => {
  it('frees future bookings for others, tells the Adviser, and blanks past ones', async () => {
    const [s, other] = await students(payload, 2)
    const future = await newSlot(payload, adviser.id, undefined, s.id)
    const withdrawn = await newSlot(payload, adviser.id, `now() + interval '2 days'`, s.id)
    const past = await newSlot(payload, adviser.id, `now() - interval '2 days'`, s.id)
    const theirs = await newSlot(payload, adviser.id, `now() + interval '3 days'`, other.id)
    await q('UPDATE consultation_slots SET cancelled_at = now() WHERE id = $1', [withdrawn])
    expect(await deletePerson(payload, s.id)).toBe(true)
    expect(sent()).toEqual([[adviser.email, 'Consultation cancelled']])
    expect(await slotRow(future)).toMatchObject({ booked_by_id: null, booked_at: null, cancelled_at: null })
    for (const id of [withdrawn, past]) expect((await slotRow(id)).booked_by_id).toBeNull()
    expect((await slotRow(theirs)).booked_by_id).toBe(other.id)
    expect((await other.post('/consultation-slots/cancel', { slot: theirs })).status).toBe(200)
    expect((await other.post('/consultation-slots/book', { slot: future })).status).toBe(200)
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
