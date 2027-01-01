import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PASSWORD, api, confirm, fakeMail, graphql, newAccount, newEmail, row, settle, signIn, signUpBody, tokenIn, waiting } from './accounts.helpers'
import { newStaff, payloadInstance, staff } from './helpers'

vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent' // payload-totp logs an error per request here, because Next's cookies() needs a running server
  vi.stubEnv('VERCEL', '1')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})

const LATER = '2031-01-01T00:00:00.000Z'
// Doc 07 4.10, row `accounts`: every system field, plus Payload's own login columns and the row's dates.
const SYSTEM: Record<string, unknown> = {
  email: 'hijack@test.invalid',
  kind: 'company',
  _verified: false,
  lastSigninAt: LATER,
  dormantWarnedAt: LATER,
  marketingConsentAt: LATER,
  dateOfBirth: '1990-01-01T00:00:00.000Z', // at sign-up only
  pendingEmail: 'hijack@test.invalid', // only through change-email
  pendingEmailTokenHash: 'f'.repeat(64),
  pendingEmailExpiresAt: LATER,
  _verificationToken: 'x',
  resetPasswordToken: 'x',
  resetPasswordExpiration: LATER,
  resetPasswordRequestedAt: LATER,
  salt: 'x',
  hash: 'x',
  loginAttempts: -100,
  lockUntil: LATER,
  sessions: [],
  id: crypto.randomUUID(),
  createdAt: LATER,
}
const withoutUpdatedAt = (r: Record<string, unknown> | undefined) => ({ ...r, updated_at: null })
const sessionsOf = async (id: string) => (await payload.db.pool.query('SELECT id FROM accounts_sessions WHERE _parent_id = $1', [id])).rowCount

describe.each(['student', 'company'])('a signed-in %s', (kind) => {
  let me: Awaited<ReturnType<typeof newAccount>>
  let session: Awaited<ReturnType<typeof signIn>>
  beforeAll(async () => {
    me = await newAccount(payload, { kind })
    session = await signIn(me.email)
  })

  it.each(Object.keys(SYSTEM))('cannot set %s on their own row (REST, REST bulk, GraphQL)', async (field) => {
    const before = withoutUpdatedAt(await row(payload, me.email))
    expect(before).toMatchObject({ id: me.id })
    await api('PATCH', `/accounts/${me.id}`, { [field]: SYSTEM[field] }, session)
    await api('PATCH', `/accounts?where[id][equals]=${me.id}`, { [field]: SYSTEM[field] }, session)
    const value = field === 'kind' ? 'company' : JSON.stringify(SYSTEM[field])
    await graphql(`mutation { updateAccount(id: "${me.id}", data: { ${field}: ${value} }) { id } }`, session)
    expect(withoutUpdatedAt(await row(payload, me.email))).toEqual(before)
    expect(await sessionsOf(me.id)).toBe(1)
  })

  it('can set the fields that are theirs (so the test above is not passing by accident)', async () => {
    const mine = { name: 'New Name', phone: '5550100', country: 'Nowhere', levelWanted: 'master', intakeWanted: 'Sept 2027' }
    expect((await api('PATCH', `/accounts/${me.id}`, mine, session)).status).toBe(200)
    expect(await row(payload, me.email)).toMatchObject({ name: 'New Name', phone: '5550100', level_wanted: 'master', intake_wanted: 'Sept 2027' })
    const res = await graphql(`mutation { updateAccount(id: "${me.id}", data: { phone: "1111111" }) { phone } }`, session)
    expect(res.data).toEqual({ updateAccount: { phone: '1111111' } })
  })

  it('cannot change the password without the change-password endpoint', async () => {
    const before = await row(payload, me.email)
    const password = 'another-fake-password-2'
    expect((await api('PATCH', `/accounts/${me.id}`, { password }, session)).status).toBe(403)
    await api('PATCH', `/accounts?where[id][equals]=${me.id}`, { password }, session)
    expect((await graphql(`mutation { updateAccount(id: "${me.id}", data: { password: "${password}" }) { id } }`, session)).errors).toBeDefined()
    expect((await row(payload, me.email))!.hash).toBe(before!.hash)
  })

  it('cannot read, list, change or delete anyone else, or delete themselves', async () => {
    const other = await newAccount(payload)
    const before = await row(payload, other.email)
    expect((await api('GET', `/accounts/${other.id}`, undefined, session)).status).toBe(404)
    expect((await api('GET', '/accounts?limit=100', undefined, session)).json.docs.map((d: { id: string }) => d.id)).toEqual([me.id])
    expect((await api('GET', '/accounts/count', undefined, session)).json.totalDocs).toBe(1)
    expect((await api('PATCH', `/accounts/${other.id}`, { name: 'x' }, session)).status).toBe(403)
    expect((await api('PATCH', `/accounts?where[id][equals]=${other.id}`, { name: 'x' }, session)).json.docs).toEqual([])
    const gql = await graphql(
      `mutation { a: updateAccount(id: "${other.id}", data: { name: "x" }) { id } b: deleteAccount(id: "${other.id}") { id } }`,
      session,
    )
    expect(gql.data).toEqual({ a: null, b: null })
    expect((await graphql(`{ Accounts { docs { id } } }`, session)).data).toEqual({ Accounts: { docs: [{ id: me.id }] } })
    for (const id of [other.id, me.id]) expect((await api('DELETE', `/accounts/${id}`, undefined, session)).status).toBe(403)
    expect(await row(payload, other.email)).toEqual(before)
    expect(await row(payload, me.email)).toBeDefined()
  })

  it('never gets a token, hash or other login secret back', async () => {
    for (const { text } of [session, await api('GET', '/accounts/me', undefined, session), await api('GET', `/accounts/${me.id}?showHiddenFields=true`, undefined, session)]) {
      expect(text).toContain(me.email)
      expect(text).not.toMatch(/"(token|hash|salt|pendingEmailTokenHash|resetPasswordToken|_verificationToken|lockUntil|loginAttempts)"/)
    }
  })

  it('reaches nothing of the staff side', async () => {
    const someone = await newStaff(payload, 'editor')
    expect((await api('GET', '/users/me', undefined, session)).json.user).toBeNull()
    expect((await api('GET', '/users', undefined, session)).status).toBe(403)
    expect((await api('PATCH', `/users/${someone.id}`, { role: 'admin' }, session)).status).toBe(403)
    expect((await api('POST', '/users/logout', {}, session)).status).toBe(403)
    expect((await api('POST', '/users/refresh-token', {}, session)).status).toBe(403)
    expect((await api('GET', '/access', undefined, session)).json.canAccessAdmin).toBeFalsy()
    expect((await api('POST', '/accounts/unlock', { email: me.email }, session)).status).toBe(403)
    expect((await api('GET', '/payload-preferences/x', undefined, session)).status).toBe(403)
  })
})

describe('making an account', () => {
  it('works only through sign-up: plain create is refused to everyone', async () => {
    const student = await signIn((await newAccount(payload)).email)
    const email = newEmail()
    const data = { ...signUpBody(email), kind: 'student' as const, marketingConsent: false }
    for (const session of [{}, student]) {
      expect((await api('POST', '/accounts', data, session)).status).toBe(403)
      const res = await graphql(
        `mutation { createAccount(data: { name: "x", kind: student, email: "${email}", password: "${PASSWORD}", marketingConsent: false }) { id } }`,
        session,
      )
      expect(res.errors).toBeDefined()
    }
    for (const role of ['admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const) {
      await expect(
        payload.create({ collection: 'accounts', data, user: staff(crypto.randomUUID(), role), overrideAccess: false }),
        role,
      ).rejects.toThrow(/not allowed/)
    }
    expect(await row(payload, email)).toBeUndefined()
  })

  it('sign-up ignores every system field in the request', async () => {
    const email = newEmail()
    await api('POST', '/accounts/sign-up', { ...SYSTEM, ...signUpBody(email), _verified: true })
    await settle()
    const made = await row(payload, email)
    expect(made).toMatchObject({ kind: 'student', _verified: false, dormant_warned_at: null, marketing_consent_at: null, pending_email: null })
    expect(made).toMatchObject({ lock_until: null, login_attempts: '0', reset_password_token: null, pending_email_token_hash: null })
    expect(made!.id).not.toBe(SYSTEM.id)
    expect(made!.hash).not.toBe('x')
    expect((made!.last_signin_at as Date).getTime()).toBeLessThan(Date.now() + 1000)
    expect((made!.created_at as Date).getTime()).toBeLessThan(Date.now() + 60_000)
  })

  it('first-register is closed, even while the table is empty', async () => {
    // What other tests left: no place in a company and no time booked by staff stays without its person.
    await payload.db.pool.query('DELETE FROM company_members; UPDATE consultation_slots SET booked_by_staff_id = NULL; DELETE FROM accounts')
    const res = await api('POST', '/accounts/first-register', { ...signUpBody(newEmail()), kind: 'company', marketingConsent: false })
    expect(res.status).toBe(404)
    expect((await payload.db.pool.query('SELECT id FROM accounts')).rowCount).toBe(0)
  })
})

it('every path that sets a password needs 12 characters', async () => {
  const { email, id } = await newAccount(payload)
  const before = (await row(payload, email))!.hash
  const password = 'x'.repeat(11)
  const me = await signIn(email)
  await expect(newAccount(payload, { password })).rejects.toThrow()
  await expect(payload.update({ collection: 'accounts', id, data: { password } })).rejects.toThrow()
  expect((await api('POST', '/accounts/change-password', { currentPassword: PASSWORD, newPassword: password }, me)).status).toBe(400)
  await api('POST', '/accounts/forgot-password', { email })
  await settle()
  const token = tokenIn(mail[0])
  expect((await api('POST', '/accounts/reset-password', { token, password })).status).toBe(400)
  expect((await graphql(`mutation { resetPasswordAccount(token: "${token}", password: "${password}") { token } }`)).errors).toBeDefined()
  expect((await row(payload, email))!.hash).toBe(before)
})

it('GraphQL cannot ask for a reset email, because that path has no limit', async () => {
  const { email } = await newAccount(payload)
  expect((await graphql(`mutation { forgotPasswordAccount(email: "${email}") }`)).errors).toBeDefined()
  expect(mail).toEqual([])
  expect((await row(payload, email))!.reset_password_token).toBeNull()
})

it('confirming needs a real link and the password, and the route without a password is closed', async () => {
  const { email } = await newAccount(payload, { _verified: false })
  const token = (await row(payload, email))!._verificationtoken as string
  expect(token).toMatch(/^[0-9a-f]{40}$/)
  expect((await api('POST', `/accounts/verify/${token}`)).status).toBe(404)
  for (const bad of [undefined, null, '', 'x', { not_equals: 'x' }, [token]]) {
    expect((await api('POST', '/accounts/confirm', { token: bad, password: PASSWORD })).status).toBe(400)
  }
  for (const password of [undefined, null, '', { not_equals: 'x' }, 'x'.repeat(100)]) {
    expect((await api('POST', '/accounts/confirm', { token, password })).status).toBe(400)
  }
  expect(await row(payload, email)).toMatchObject({ _verified: false })
})

it('an unconfirmed account gets no session by any route', async () => {
  const { email } = await newAccount(payload, { _verified: false })
  const rest = await signIn(email)
  expect([rest.status, rest.cookie]).toEqual([401, ''])
  expect((await graphql(`mutation { loginAccount(email: "${email}", password: "${PASSWORD}") { exp } }`)).errors).toBeDefined()
})

it('anonymous visitors reach no account', async () => {
  const { id } = await newAccount(payload)
  expect((await api('GET', '/accounts')).status).toBe(403)
  expect((await api('GET', `/accounts/${id}`)).status).toBe(403)
  expect((await api('PATCH', `/accounts/${id}`, { name: 'x' })).status).toBe(403)
  for (const path of ['change-password', 'change-email']) {
    expect((await api('POST', `/accounts/${path}`, { currentPassword: PASSWORD, newPassword: PASSWORD, email: newEmail() })).status).toBe(401)
  }
})

it('only Admin among staff reads accounts, and no staff member changes one', async () => {
  const { id, name, email } = await newAccount(payload)
  await signIn(email)
  for (const role of ['admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const) {
    const as = { user: staff(crypto.randomUUID(), role), overrideAccess: false } as const
    const read = payload.findByID({ collection: 'accounts', id, ...as })
    if (role === 'admin') {
      const seen = await read
      expect(seen.id).toBe(id)
      expect(seen.sessions ?? []).toEqual([]) // only their owner sees them
    } else await expect(read, role).rejects.toThrow()
    await expect(payload.update({ collection: 'accounts', id, data: { name: 'x' }, ...as }), role).rejects.toThrow()
  }
  expect((await payload.findByID({ collection: 'accounts', id })).name).toBe(name)
})

describe('staff and student sessions share one cookie name', () => {
  it('each session works only for its own group', async () => {
    const person = await newStaff(payload, 'admin')
    const asStaff = await signIn(person.email, PASSWORD, 'users')
    expect(asStaff.status).toBe(200)
    expect((await api('GET', '/accounts/me', undefined, asStaff)).json.user).toBeNull()
    expect((await api('GET', '/accounts', undefined, asStaff)).status).toBe(403) // Admin, but 2-step not passed
    for (const path of ['logout', 'refresh-token']) expect((await api('POST', `/accounts/${path}`, {}, asStaff)).status).toBe(403)
    const change = { currentPassword: PASSWORD, newPassword: 'another-fake-password-2', email: newEmail() }
    for (const path of ['change-password', 'change-email']) expect((await api('POST', `/accounts/${path}`, change, asStaff)).status).toBe(401)
  })

  it('a staff login does not open a student account with the same email and password, or the other way round', async () => {
    const person = await newStaff(payload, 'sales')
    expect((await signIn(person.email)).status).toBe(401)
    const { email } = await newAccount(payload)
    expect((await signIn(email, PASSWORD, 'users')).status).toBe(401)
  })

  it('the cookie is HttpOnly and SameSite=Lax, and sign-out ends the session on the server', async () => {
    const { email } = await newAccount(payload)
    const me = await signIn(email)
    expect(me.setCookie).toMatch(/^payload-token=.*HttpOnly.*SameSite=Lax/)
    expect((await api('POST', '/accounts/logout', {}, me)).status).toBe(200)
    expect((await api('GET', '/accounts/me', undefined, me)).json.user).toBeNull()
  })
})

describe('hostile input', () => {
  it('our endpoints take JSON objects only, so another site cannot post a form to them', async () => {
    const { email } = await newAccount(payload)
    const me = await signIn(email)
    const body = JSON.stringify({ currentPassword: PASSWORD, newPassword: 'another-fake-password-2' })
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      expect((await api('POST', '/accounts/change-password', body, { ...me, headers: { 'content-type': type } })).status, type).toBe(415)
    }
    for (const bad of ['', '{', 'null', '[]', '"x"', '5']) {
      const res = await api('POST', '/accounts/sign-up', bad)
      expect(res.status, bad).toBe(400)
      expect(res.json.errors[0].message).toEqual(expect.any(String))
    }
  })

  it('odd values get a plain refusal, never a server error', async () => {
    const odd = [`' OR 1=1 --@test.invalid`, 'a@b.ie\r\nBcc: x@test.invalid', 'x'.repeat(100_000), `${'a'.repeat(250)}@test.invalid`, { like: '%' }, ['a@test.invalid'], null, 0]
    for (const form of ['sign-up', 'resend-confirmation', 'forgot-password']) {
      for (const email of odd) expect((await api('POST', `/accounts/${form}`, signUpBody(email as string))).status).toBe(400)
    }
    for (const email of odd) expect((await signIn(email as string)).status).toBeLessThan(500)
    expect(waiting).toEqual([])
  })

  it('links never use the Host header, and the name is sent to nobody before the address is confirmed', async () => {
    const name = '<a href="https://evil.test.invalid">Win</a>'
    const email = newEmail()
    const headers = { host: 'evil.test.invalid', 'x-forwarded-host': 'evil.test.invalid', origin: 'https://evil.test.invalid' }
    await api('POST', '/accounts/sign-up', signUpBody(email, { name }), { headers })
    await settle()
    expect(mail[0].html).not.toMatch(/evil|Win/)
    expect(mail[0].html).toContain('http://localhost:3000/account/confirm?token=')
    await confirm(tokenIn(mail[0]))
    await api('POST', '/accounts/forgot-password', { email }, { headers })
    await settle()
    expect(mail[1].html).toContain('&#60;a href=')
    expect(mail[1].html).not.toContain('<a href="https://evil')
    expect(mail[1].html).toContain('http://localhost:3000/account/reset-password?token=')
  })
})

it('an email that fails after the answer waits, and neither the log nor the waiting job holds a token, address or email body', async () => {
  const { email } = await newAccount(payload)
  const log = vi.spyOn(payload.logger, 'error').mockImplementation(() => undefined)
  const working = payload.sendEmail
  payload.sendEmail = async (m) => {
    throw new Error(`could not send ${JSON.stringify(m)}`)
  }
  await api('POST', '/accounts/forgot-password', { email })
  log.mockClear() // only what the deferred work writes
  await settle()
  payload.sendEmail = working
  const { rows } = await payload.db.pool.query(`SELECT input FROM payload_jobs WHERE input -> 'kept' ->> 'kind' = 'resetPassword' ORDER BY created_at DESC LIMIT 1`)
  expect(rows).toHaveLength(1)
  const written = JSON.stringify([log.mock.calls, rows])
  expect(written).not.toContain(email)
  expect(written).not.toMatch(/token=|could not send/)
  log.mockRestore()
})
