import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { deletePerson } from '../src/accounts/deletePerson'
import { signedIn } from './accountItems.helpers'
import { PASSWORD, api, fakeMail, row, settle, signIn, signUpBody, waiting } from './accounts.helpers'
import { publish } from './facts.helpers'
import { payloadInstance } from './helpers'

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

  it('is for the signed-in student only: not visitors, not company people, and never someone else', async () => {
    const [s, victim, company] = [await signedIn(payload), await signedIn(payload), await signedIn(payload, { kind: 'company' })]
    expect((await api('POST', '/accounts/delete', { currentPassword: PASSWORD })).status).toBe(401)
    expect((await company.post('/accounts/delete', { currentPassword: PASSWORD })).status).toBe(403)
    await s.post('/accounts/delete', { currentPassword: PASSWORD, id: victim.id, account: victim.id, email: victim.email })
    expect((await victim.me()).id).toBe(victim.id)
    expect((await company.me()).id).toBe(company.id)
  })

  it('an old password cannot delete the account when a reset lands right after the check', async () => {
    const s = await signedIn(payload)
    const token = await payload.forgotPassword({ collection: 'accounts', data: { email: s.email }, disableEmail: true })
    const real = payload.login
    const spy = vi.spyOn(payload, 'login').mockImplementation((async (args: Parameters<typeof real>[0]) => {
      try {
        return await real.call(payload, args)
      } finally {
        await api('POST', '/accounts/reset-password', { token, password: NEW_PASSWORD })
      }
    }) as typeof real)
    expect((await s.post('/accounts/delete', { currentPassword: PASSWORD })).status).toBe(409)
    spy.mockRestore()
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

  // M8 and M9 add papers, messages and bookings: each must join deletePerson (doc 07 7.2) before it is listed here.
  it('every table that points at an account is known to the delete routine', async () => {
    const links = await q(`
      SELECT DISTINCT c.conrelid::regclass::text AS name FROM pg_constraint c WHERE c.contype = 'f' AND c.confrelid = 'accounts'::regclass
      UNION SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name LIKE '%account_id%'
      ORDER BY 1`)
    expect(links.map((l) => l.name)).toEqual([
      'accounts_sessions', // cascade
      'application_events',
      'applications',
      'payload_locked_documents_rels', // staff edit locks, cascade
      'payload_preferences_rels', // staff only, cascade
      'saved_items',
      'signin_log',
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
