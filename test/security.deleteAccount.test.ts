import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { PASSWORD, api, fakeMail, row, settle, signIn, signUpBody, waiting } from './accounts.helpers'
import { applicant, offering, whileHeld } from './applications.helpers'
import { publish } from './facts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { newSlot } from './portal.helpers'
import { during, watchHash } from './signIn.helpers'
// After the helpers: they load the app's config first.
import { deletePerson } from '../src/accounts/deletePerson'

vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent' // payload-totp logs an error per request: Next's cookies() needs a running server
})
afterAll(() => payload.destroy())
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const NEW_PASSWORD = 'another-fake-password-2'

describe('delete my account', () => {
  it('needs the password, then removes every trace, ends all sessions, clears the cookie and sends one email', async () => {
    const [s, other] = [await signedIn(payload), await signedIn(payload)]
    const second = await signIn(s.email)
    const course = (await publish(payload, 'courses')).id
    for (const person of [s, other]) await person.post('/saved-items/save', { course })

    for (const currentPassword of ['wrong-password-123', '', undefined, { a: 1 }]) {
      expect((await s.post('/accounts/delete', { currentPassword })).status).toBe(400)
    }
    expect((await s.me()).id).toBe(s.id)

    const res = await s.post('/accounts/delete', { currentPassword: PASSWORD })
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toMatch(/^payload-token=;.*HttpOnly/)
    await settle()
    expect(mail.map((m) => [m.to, m.subject])).toEqual([[s.email, 'Your account was deleted']])
    for (const words of ['quote requests and sign-ups for news', 'still open are withdrawn']) expect(mail[0].html).toContain(words)

    expect(await row(payload, s.email)).toBeUndefined()
    for (const [table, column] of [['saved_items', 'account_id'], ['signin_log', 'account_id'], ['accounts_sessions', '_parent_id']]) {
      expect(await q(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [s.id]), table).toEqual([])
    }
    expect(await s.me()).toBeNull()
    expect((await api('GET', '/accounts/me', undefined, { cookie: second.cookie })).json.user).toBeNull()
    expect((await signIn(s.email)).status).toBe(401)
    expect((await s.post('/accounts/delete', { currentPassword: PASSWORD })).status).toBe(401)

    expect(await other.saved()).toHaveLength(1)
    expect((await api('POST', '/accounts/sign-up', signUpBody(s.email))).status).toBe(200) // the address is free again
    await settle()
    expect(await row(payload, s.email)).toMatchObject({ _verified: false })
  })

  // Company people too since M10 (GDPR erasure); before that they got 403.
  it('is for the signed-in person only: not visitors, never someone else', async () => {
    const [s, victim, company] = [await signedIn(payload), await signedIn(payload), await signedIn(payload, { kind: 'company' })]
    expect((await api('POST', '/accounts/delete', { currentPassword: PASSWORD })).status).toBe(401)
    await s.post('/accounts/delete', { currentPassword: PASSWORD, id: victim.id, account: victim.id, email: victim.email })
    expect((await victim.me()).id).toBe(victim.id)
    expect((await company.me()).id).toBe(company.id)
    expect((await company.post('/accounts/delete', { currentPassword: 'wrong-password-123' })).status).toBe(400)
    expect((await company.post('/accounts/delete', { currentPassword: PASSWORD, id: victim.id })).status).toBe(200)
    expect((await victim.me()).id).toBe(victim.id)
    expect(await payload.db.pool.query('SELECT 1 FROM accounts WHERE id = $1', [company.id]).then((r) => r.rowCount)).toBe(0)
  })

  it('an old password cannot delete the account when a reset lands during the check', async () => {
    const s = await signedIn(payload)
    const token = await payload.forgotPassword({ collection: 'accounts', data: { email: s.email }, disableEmail: true })
    const [{ salt }] = await q('SELECT salt FROM accounts WHERE id = $1', [s.id])
    const race = during(salt, () => api('POST', '/accounts/reset-password', { token, password: NEW_PASSWORD }))
    expect([400, 409]).toContain((await s.post('/accounts/delete', { currentPassword: PASSWORD })).status)
    watchHash(undefined)
    expect(race.ran, 'the race did not happen').toBe(true)
    expect((await signIn(s.email, NEW_PASSWORD)).status).toBe(200)
  })

  it('a login that overlaps the delete gets no session and brings nothing back', async () => {
    const s = await signedIn(payload)
    const real = payload.db.updateOne
    const spy = vi.spyOn(payload.db, 'updateOne').mockImplementation(async (write) => {
      spy.mockRestore()
      expect(await deletePerson(payload, s.id)).toBe(true)
      return real.call(payload.db, write)
    })
    const late = await signIn(s.email)
    expect(late.status).toBeGreaterThanOrEqual(400)
    expect(late.status).toBeLessThan(500)
    expect(late.setCookie).not.toContain('payload-token=ey')
    expect(await row(payload, s.email)).toBeUndefined()
    expect(await deletePerson(payload, s.id)).toBe(false)
  })

  describe('with applications, a booked consultation and messages at once', () => {
    const everything = async () => {
      const s = await applicant(payload)
      const adviser = await newStaff(payload, 'adviser')
      const [sent, draft] = [await s.sent(), await s.start()]
      const slot = await newSlot(payload, adviser.id, undefined, s.id)
      await s.post('/messages/send', { body: `Private words of ${s.id}` })
      await settle()
      mail.length = 0
      const state = async () => ({
        applications: await q('SELECT id, outcome, student_id FROM applications WHERE id = ANY($1)', [[sent, draft]]),
        slot: (await q('SELECT booked_by_id, booked_at IS NOT NULL AS booked, cancelled_at IS NOT NULL AS withdrawn FROM consultation_slots WHERE id = $1', [slot]))[0],
        messages: await q('SELECT 1 FROM messages WHERE body = $1', [`Private words of ${s.id}`]),
      })
      return { s, adviser, sent, draft, slot, state }
    }

    it('closes the one, withdraws the other, and tells each person once', async () => {
      const { s, adviser, sent, state } = await everything()
      expect((await s.post('/accounts/delete', { currentPassword: PASSWORD })).status).toBe(200)
      await settle()
      expect(await state()).toEqual({ applications: [{ id: sent, outcome: 'withdrawn', student_id: null }], slot: { booked_by_id: null, booked: true, withdrawn: true }, messages: [] })
      expect(mail.map((m) => [m.to, m.subject]).sort()).toEqual([[adviser.email, 'Consultation cancelled'], [s.email, 'Your account was deleted']].sort())
      const { html } = mail.find((m) => m.to === s.email)!
      for (const part of ['bookings and messages', 'applications you had not sent', 'we keep a short record']) expect(html).toContain(part)
    })

    it('is all or nothing: when the last step fails, all of it is still there and nobody is told', async () => {
      const { s, state } = await everything()
      const before = await state()
      expect(before).toMatchObject({ applications: [{ student_id: s.id }, { student_id: s.id }], slot: { booked_by_id: s.id, booked: true, withdrawn: false }, messages: [{}] })
      const { drizzle } = payload.db
      const real = drizzle.transaction.bind(drizzle)
      const spy = vi.spyOn(drizzle, 'transaction').mockImplementationOnce(((work: (tx: unknown) => Promise<unknown>) =>
        real(async (tx) => {
          await work(tx)
          throw new Error('late')
        })) as never)
      await expect(deletePerson(payload, s.id)).rejects.toThrow('late')
      spy.mockRestore()
      expect(await state()).toEqual(before)
      expect(mail).toEqual([])
    })

    it('locks the account before the slot and the applications', async () => {
      const { s, sent, slot } = await everything()
      const account: [string, string] = ['SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', s.id]
      const free = ['consultation_slots', 'applications'].map((table, i): [string, string] => [`SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE NOWAIT`, [slot, sent][i]])
      expect(await whileHeld(payload, account, () => deletePerson(payload, s.id), free)).toBe(true)
    })

    it('a booking, a start and a send at the same moment leave nothing open without a student', async () => {
      for (let i = 0; i < 5; i++) {
        const { s, draft, slot, adviser } = await everything()
        const [intake, next] = [await offering(payload), await newSlot(payload, adviser.id, `now() + interval '2 days'`)]
        await s.answer(draft)
        await s.post('/consultation-slots/cancel', { slot })
        const [deleted, ...others] = await Promise.all([
          deletePerson(payload, s.id),
          s.post('/consultation-slots/book', { slot: next }),
          s.post('/applications/start', { offering: intake }),
          s.post(`/applications/${draft}/send`, {}),
        ])
        await settle()
        expect(deleted).toBe(true)
        expect(others.map((r) => r.status).filter((code) => code >= 500)).toEqual([])
        expect(await q('SELECT 1 FROM applications WHERE student_email = $1 AND closed_at IS NULL', [s.email])).toEqual([])
        expect(await q('SELECT booked_by_id, booked_at FROM consultation_slots WHERE adviser_id = $1 AND (booked_by_id IS NOT NULL OR (booked_at IS NOT NULL AND cancelled_at IS NULL))', [adviser.id])).toEqual([])
      }
    })
  })

  // M8 adds papers: they must join deletePerson (doc 07 7.2) before they are listed here.
  it('every table that points at an account is known to the delete routine', async () => {
    const links = await q(`
      SELECT DISTINCT c.conrelid::regclass::text AS name FROM pg_constraint c WHERE c.contype = 'f' AND c.confrelid = 'accounts'::regclass
      UNION SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name LIKE '%account_id%'
      ORDER BY 1`)
    expect(links.map((l) => l.name)).toEqual([
      'accounts_sessions', // cascade
      'application_events',
      'applications',
      'companies', // main_contact_account_id: blanked by the database (SN); the company stays (doc 07 7.1)
      'company_members',
      'consultation_slots',
      'document_access_log', // step 8 blanks the student; no foreign key
      'messages',
      'payload_locked_documents_rels', // staff edit locks, cascade
      'payload_preferences_rels', // staff only, cascade
      'privacy_log', // keeps the id on purpose: it shows whose data an Admin exported or deleted, and leads to nobody once the account is gone (D-236)
      'saved_items',
      'signin_log',
      'student_documents', // step 6, proof of enrolment kept
    ])
  })
})

describe('sign-in log of accounts', () => {
  const tries = async (id: string) => (await q('SELECT success, user_id FROM signin_log WHERE account_id = $1 ORDER BY id', [id])).map((r) => r.success)

  it('records good and bad sign-ins, a refused unconfirmed one, and a sign-in by password reset', async () => {
    const s = await signedIn(payload)
    await signIn(s.email, 'wrong-password-123')
    const token = await payload.forgotPassword({ collection: 'accounts', data: { email: s.email }, disableEmail: true })
    await api('POST', '/accounts/reset-password', { token, password: NEW_PASSWORD })
    expect(await tries(s.id)).toEqual([true, false, true])
    await q('UPDATE accounts SET _verified = false WHERE id = $1', [s.id])
    await signIn(s.email, NEW_PASSWORD)
    expect(await tries(s.id)).toEqual([true, false, true, false])
  })

  it('asking for the password again is not a sign-in, right or wrong', async () => {
    const s = await signedIn(payload)
    for (const currentPassword of ['wrong-password-123', PASSWORD]) {
      await s.post('/accounts/change-email', { email: 'new@test.invalid', currentPassword })
      await s.post('/accounts/change-password', { newPassword: PASSWORD, currentPassword })
    }
    expect(await tries(s.id)).toEqual([true])
  })
})
