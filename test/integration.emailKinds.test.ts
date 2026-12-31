import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, waiting } from './accounts.helpers'
import { applicant } from './applications.helpers'
import { emailService, realEmail } from './emailService.helpers'
import { newStaff, payloadInstance } from './helpers'
import { newMeet, newSlot, staffMember, students } from './portal.helpers'
import { ip, signupBody, signupsOf, tokenOf } from './leads.helpers'
import { mail, mailNow } from '../src/email/mail'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// Each kind of email: refused, it waits as ids only and goes out later; its reason gone, nothing is sent. Then the 100 of a day (E4).
let payload: Payload
let s: Awaited<ReturnType<typeof emailService>>
let adviser: Awaited<ReturnType<typeof staffMember>>
let admin: typeof adviser
const staffEmail = async (id: string) => { const email = realEmail(); await payload.update({ collection: 'users', id, data: { email } }); return email }
beforeAll(async () => {
  payload = await payloadInstance(); payload.logger.level = 'silent'
  s = await emailService(payload)
  await s.q(`BEGIN; SET LOCAL iec.staff_change = 'on'; UPDATE users SET deactivated_at = now() WHERE role IN ('adviser', 'admin'); COMMIT`)
  adviser = await staffMember(payload, 'adviser'); admin = await staffMember(payload, 'admin')
  adviser.email = await staffEmail(adviser.id); admin.email = await staffEmail(admin.id)
})
afterAll(async () => { vi.unstubAllEnvs(); s.stop(); await s.q('DELETE FROM consultation_slots WHERE adviser_id = ANY($1)', [[adviser.id, admin.id]]); await payload.destroy() })
beforeEach(async () => { vi.restoreAllMocks(); waiting.length = 0; await s.reset() })

const real = async <T extends { id: string; email: string }>(who: T) => { const email = realEmail(); await s.q('UPDATE accounts SET email = $2 WHERE id = $1', [who.id, email]); return { ...who, email } }
const student = async () => real((await students(payload, 1))[0])
const ok = async (answer: Promise<{ status: number }>) => { const res = await answer; expect(res.status, JSON.stringify(res)).toBe(200); await s.settle() }
const kinds = async () => (await s.waits()).map((w) => w.kind)
const HOUR = 3_600_000

describe('applications', () => {
  it('sent while the service is down: the student and every active Admin hear of it later', async () => {
    const a = await real(await applicant(payload)); s.mode = 'down'
    const id = await a.sent(); await s.settle()
    expect((await s.waits()).map((w) => [w.kind, w.ids])).toEqual([['applicationWaits', { id }], ['somethingChanged', { id, status: 'sent_to_iec' }]])
    expect(await s.later()).toEqual([[a.email, 'Something changed in your account'], [admin.email, 'A new application is waiting']].sort())
    expect(await s.waits()).toEqual([])
  })
  it('another status meanwhile: only the last change is told, and no Admin is called to an application that is in work', async () => {
    const a = await real(await applicant(payload)); s.mode = 'down'
    const id = await a.sent(); await s.settle()
    await ok(admin.browser.change(id, { status: 'offer' }))
    expect(await kinds()).toEqual(['applicationWaits', 'somethingChanged', 'somethingChanged'])
    expect(await s.later()).toEqual([[a.email, 'Something changed in your account']]); expect(await s.waits()).toEqual([])
  })
  it('the student is gone: nothing is sent', async () => {
    const a = await real(await applicant(payload)); s.mode = 'down'
    await a.sent(); await s.settle(); await s.q('DELETE FROM accounts WHERE id = $1', [a.id])
    expect((await s.later()).filter(([to]) => to === a.email)).toEqual([])
  })
})

describe('news', () => {
  const subscribe = async (body: object) => ok(api('POST', '/signups/subscribe', body, { ip: ip() }))
  it('refused: waits without address or link, then goes out with the link that the row knows, and it works', async () => {
    const body = signupBody({ email: realEmail(), marketingConsent: true }); s.mode = 'down'; await subscribe(body)
    const [w] = await s.waits(); expect(w.kind).toBe('confirmSignup'); expect(JSON.stringify(w.input)).not.toMatch(/@|token|http/)
    expect(await s.later()).toEqual([[body.email, 'Confirm your email address']]); expect(s.got[0].html).toContain('news and offers')
    expect((await api('POST', '/signups/confirm', { token: tokenOf(s.got[0].html, 'confirm') })).status).toBe(200)
  })
  it('tried twice while the service is down: one email, with the newest link; the older link is over', async () => {
    const body = signupBody({ email: realEmail() }); s.mode = 'down'; await subscribe(body); const old = tokenOf(s.got[0].html, 'confirm')
    await subscribe(body); expect(await kinds()).toEqual(['confirmSignup']); expect(await s.later()).toHaveLength(1)
    const token = tokenOf(s.got[0].html, 'confirm'); expect(token).not.toBe(old)
    expect((await api('POST', '/signups/confirm', { token: old })).status).toBe(400); expect((await api('POST', '/signups/confirm', { token })).status).toBe(200)
  })
  it.each(['confirm', 'unsubscribe'] as const)('%s meanwhile, with the link of a try that did arrive: nothing is sent', async (path) => {
    const body = signupBody({ email: realEmail() }); s.mode = 'down'; await subscribe(body)
    expect((await api('POST', `/signups/${path}`, { token: tokenOf(s.got[0].html, 'confirm') })).status).toBe(200)
    expect(await s.later()).toEqual([]); expect(await s.waits()).toEqual([])
  })
  it('three tries at the same moment: an email holds the link that works', async () => {
    const body = signupBody({ email: realEmail() })
    await Promise.all(Array.from({ length: 3 }, () => api('POST', '/signups/subscribe', body, { ip: ip() }))); await Promise.all(waiting.splice(0).map((work) => work()))
    const [row] = await signupsOf(payload, body.email); const { hashToken } = await import('../src/companies/data')
    expect(s.got.map((g) => hashToken(tokenOf(g.html, 'confirm')))).toContain(row.unsubscribe_token_hash)
  })
})

describe('consultations', () => {
  const booked = async () => { const who = await student(); return { who, slot: await newSlot(payload, adviser.id, `now() + interval '30 hours' + random() * interval '900 days'`, who.id, newMeet()) } }
  const free = async (link = newMeet()) => ({ who: await student(), slot: await newSlot(payload, adviser.id, `now() + interval '30 hours' + random() * interval '900 days'`, null, link) })
  // What is done, and what each then gets. `undo` takes the reason away.
  const gone = (slot: string) => s.q('UPDATE consultation_slots SET cancelled_at = now() WHERE id = $1', [slot])
  const cases = [
    ['slotBooked', free, (w, slot) => w.post('/consultation-slots/book', { slot }), 'Consultation booked', 'Consultation booked', gone],
    ['bookedForYou', free, (w, slot) => adviser.post('/consultation-slots/book-for', { slot, student: w.id }), 'Consultation booked', 'Consultation booked', gone],
    ['consultationChanged', booked, (_, slot) => admin.post('/consultation-slots/reassign', { slot, adviser: adviser.id, meetLink: newMeet() }), 'Your consultation has changed', null, gone],
    ['bookingCancelled', booked, (w, slot) => w.post('/consultation-slots/cancel', { slot }), 'Consultation cancelled', 'Consultation cancelled', null],
    ['cancelledForYou', booked, (w, slot) => adviser.post('/consultation-slots/cancel-for', { slot, student: w.id }), 'Consultation cancelled', 'Consultation cancelled', null],
    ['slotWithdrawn', booked, (_, slot) => admin.post('/consultation-slots/withdraw', { slot }), 'Consultation cancelled by us', 'Consultation cancelled by us', null],
  ] as [string, typeof booked, (who: Awaited<ReturnType<typeof student>>, slot: string) => Promise<{ status: number }>, string, string | null, typeof gone | null][]

  it.each(cases)('%s: refused, it waits and goes out to the same people', async (kind, make, act, toStudent, toStaff) => {
    const { who, slot } = await make(); s.mode = 'down'; await ok(act(who, slot))
    const all = await s.waits(); expect(all.map((w) => w.kind)).toContain(kind); expect(JSON.stringify(all.map((w) => w.input))).not.toMatch(/@|meet\.google|Test Student/)
    expect(await s.later()).toEqual([[who.email, toStudent], ...(toStaff ? [[adviser.email, toStaff]] : [])].sort()); expect(await s.waits()).toEqual([])
    for (const { html } of s.got) { expect(html).toContain('(the time in Dublin)'); expect(html).not.toContain('meet.google.com') }
  })
  it.each(cases)('%s: its reason is gone, or the people are, and nothing is sent', async (_, make, act, __, ___, undo) => {
    const { who, slot } = await make(); s.mode = 'down'; await ok(act(who, slot)); const error = vi.spyOn(payload.logger, 'error')
    if (undo) await undo(slot)
    else {
      await s.q('DELETE FROM accounts WHERE id = $1', [who.id]); await s.q('UPDATE consultation_slots SET adviser_id = $2 WHERE id = $1', [slot, admin.id])
    }
    expect(await s.later()).toEqual([]); expect(await s.waits()).toEqual([]); expect(error).not.toHaveBeenCalled()
  })
  it.each(cases)('%s: the consultation would have started: nothing is sent, and one line for each says so', async (_, make, act) => {
    const { who, slot } = await make(); s.mode = 'down'; await ok(act(who, slot)); const n = (await s.waits()).length
    await s.q(`UPDATE consultation_slots SET starts_at = now() - interval '1 minute' WHERE id = $1`, [slot]); const error = vi.spyOn(payload.logger, 'error')
    expect(await s.later()).toEqual([]); expect(error.mock.calls).toEqual(Array(n).fill([{ msg: 'an email was given up', kind: 'too late' }]))
  })
  it('booked and cancelled while the service is down: nobody hears of the booking any more, both of the cancellation', async () => {
    const { who, slot } = await free(); s.mode = 'down'
    await ok(who.post('/consultation-slots/book', { slot })); await ok(who.post('/consultation-slots/cancel', { slot }))
    expect((await s.later()).map(([, subject]) => subject)).toEqual(['Consultation cancelled', 'Consultation cancelled'])
  })
  it('the student deletes the account: the Adviser of the booked time hears of it, also later', async () => {
    const { deletePerson } = await import('../src/accounts/deletePerson')
    const { who } = await booked(); s.mode = 'down'; expect(await deletePerson(payload, who.id)).toBe(true)
    expect(await s.later()).toEqual([[adviser.email, 'Consultation cancelled']])
  })
})

describe('the 100 of a day', () => {
  const NOON = Date.UTC(2031, 4, 5, 12)
  const at = (time: number) => vi.spyOn(Date, 'now').mockReturnValue(time)
  // One that goes at once: "you already have an account". It also brings the number of the service with its answer.
  const now = async (used: number | null) => { s.used = used; const who = await student(); return mail(payload, 'alreadyRegistered', { id: who.id }) }
  const wait = async () => { const a = await real(await applicant(payload)); const id = await a.start(); const ids = { id, status: 'started' }; return { a, ids, go: () => mail(payload, 'somethingChanged', ids) } }

  it('the 80th goes, the 81st waits until 00:05 UTC, one that does not wait goes beside it, and the next day all go', async () => {
    at(NOON); const [first, second] = [await wait(), await wait()]
    expect(await now(79)).toBe('sent'); s.used = 80; expect(await first.go()).toBe('sent')
    s.got.length = 0; expect(await second.go()).toBe('waiting'); expect(s.got).toEqual([])
    const [w] = await s.waits(); expect(new Date(w.wait_until).toISOString()).toBe('2031-05-06T00:05:00.000Z')
    expect(await now(81)).toBe('sent')
    // Still the same day: it waits on, however often the queue looks.
    expect(await s.later()).toEqual([]); expect(await kinds()).toEqual(['somethingChanged'])
    vi.restoreAllMocks(); at(Date.UTC(2031, 4, 6, 0, 5)); s.used = 1
    expect(await s.later()).toEqual([[second.a.email, 'Something changed in your account']]); expect(await s.waits()).toEqual([])
  })
  it('one email to three people at 79 waits: the 81st is among them', async () => {
    at(NOON); expect(await now(79)).toBe('sent')
    const more = [await newStaff(payload, 'admin'), await newStaff(payload, 'admin')]; for (const { id } of more) await staffEmail(id)
    const a = await real(await applicant(payload)); s.used = 79; const id = await a.sent(); waiting.length = 0
    expect(await mail(payload, 'applicationWaits', { id })).toBe('waiting')
    await s.q(`BEGIN; SET LOCAL iec.staff_change = 'on'; UPDATE users SET deactivated_at = now() WHERE id IN ('${more[0].id}', '${more[1].id}'); COMMIT`)
  })
  it('the highest number of the day counts: an answer that comes late with a lower one does not open the door again', async () => {
    at(NOON); await now(85); await now(60); expect(await (await wait()).go()).toBe('waiting')
  })
  it('no number from the service, as on a paid plan: nothing waits', async () => {
    at(NOON); for (let n = 0; n < 3; n++) expect(await now(null)).toBe('sent')
    expect(await (await wait()).go()).toBe('sent'); expect(await s.q(`SELECT 1 FROM form_rate WHERE key_hash LIKE 'emails%'`)).toEqual([])
  })
  it('at 70 one error line a day, without an address; also when several come at once', async () => {
    const people = [await student(), await student(), await student(), await student(), await student()]
    const tell = (n: number, used: number) => { s.used = used; return mail(payload, 'alreadyRegistered', { id: people[n].id }) }
    at(NOON); const said = vi.spyOn(payload.logger, 'error')
    await tell(0, 69); expect(said).not.toHaveBeenCalled()
    await Promise.all([1, 2, 3, 4].map((n) => tell(n, 71))); await tell(0, 75)
    expect(said.mock.calls).toEqual([[{ msg: 'most emails of today are used', kind: '70 of 100' }]])
    vi.restoreAllMocks(); at(NOON + 24 * HOUR); const next = vi.spyOn(payload.logger, 'error'); await tell(0, 70); expect(next).toHaveBeenCalledTimes(1)
  })
  it('the service refuses for the day: that is known too, so notices wait without being tried', async () => {
    at(NOON); s.mode = 'quota'; expect(await now(null)).toBe('waiting'); s.got.length = 0
    expect(await (await wait()).go()).toBe('waiting'); expect(s.got).toEqual([])
  })
  it('an email outside mail() counts as well', async () => {
    at(NOON); s.used = 80; await mailNow(payload, { to: realEmail(), subject: 'x', html: 'x' }); expect(await (await wait()).go()).toBe('waiting')
  })
  it('an answer from before midnight does not count for the new day', async () => {
    at(Date.UTC(2031, 4, 5, 23, 59, 59)); const real_ = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (...a) => { const res = await real_(...a); at(Date.UTC(2031, 4, 6, 0, 0, 1)); return res })
    expect(await now(95)).toBe('sent'); s.used = 1; expect(await (await wait()).go()).toBe('sent')
  })
  it('a notice that would be over by midnight goes at once and is not lost', async () => {
    at(NOON); await now(85); const { a, go } = await wait(); expect(await go()).toBe('waiting')
    vi.restoreAllMocks(); at(NOON + 24 * HOUR); await now(85); expect(await s.later()).toEqual([]) // the second day: still time
    vi.restoreAllMocks(); at(NOON + 47 * HOUR); await now(85); expect(await s.later()).toEqual([[a.email, 'Something changed in your account']])
  })
  it('the key is taken out while a notice waits for midnight: it goes on waiting and stands in no log', async () => {
    at(NOON); await now(85); const { a, go } = await wait(); expect(await go()).toBe('waiting'); s.off()
    const info = vi.spyOn(payload.logger, 'info'); await s.later(); expect(JSON.stringify(info.mock.calls)).not.toContain(a.email); expect(await s.waits()).toHaveLength(1)
    expect(await (await wait()).go()).toBe('off') // a new one: nothing is kept
  })
  it('the count cannot be read or written: the email goes out all the same', async () => {
    at(NOON); const { go } = await wait(); s.used = 90; const { drizzle } = payload.db; const execute = drizzle.execute.bind(drizzle)
    const { PgDialect } = await import('@payloadcms/db-postgres/drizzle/pg-core')
    vi.spyOn(drizzle, 'execute').mockImplementation(((query: never) => (/form_rate/.test(new PgDialect().sqlToQuery(query).sql) ? Promise.reject(new Error('no')) : execute(query))) as never)
    expect(await go()).toBe('sent')
  })
})
