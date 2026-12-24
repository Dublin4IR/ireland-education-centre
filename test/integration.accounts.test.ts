import { pbkdf2Sync } from 'node:crypto'
import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { overLimit } from '../src/db/formRate'
import { PASSWORD, api, confirm, fakeMail, newAccount, newEmail, row, settle, signIn, signUpBody, tokenIn, waiting } from './accounts.helpers'
import { newStaff, payloadInstance } from './helpers'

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
  vi.stubEnv('VERCEL', '1') // so the tests can come from different addresses
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})

const signUp = async (email: string, more: object = {}) => {
  const res = await api('POST', '/accounts/sign-up', signUpBody(email, more))
  await settle()
  return res
}
const NEW_PASSWORD = 'another-fake-password-2'

describe('sign-up', () => {
  it('makes an unconfirmed student who can sign in only after confirming', async () => {
    const email = newEmail()
    const res = await signUp(`  ${email.toUpperCase()} `, { marketingConsent: true })
    expect(res.status).toBe(200)
    const made = await row(payload, email)
    expect(made).toMatchObject({ kind: 'student', name: 'Test Student', _verified: false, marketing_consent: true })
    expect((made!.date_of_birth as Date).toISOString()).toBe('2000-01-31T00:00:00.000Z')
    expect(Date.now() - (made!.marketing_consent_at as Date).getTime()).toBeLessThan(60_000)
    expect(made!.last_signin_at).toBeInstanceOf(Date)

    expect(mail).toHaveLength(1)
    expect(mail[0]).toMatchObject({ to: email, subject: 'Confirm your email address' })
    const early = await signIn(email)
    expect([early.status, early.cookie]).toEqual([401, ''])

    const token = tokenIn(mail[0])
    expect((await confirm(token)).status).toBe(200)
    expect((await confirm(token)).status).toBe(400) // works once
    await payload.db.pool.query(`UPDATE accounts SET last_signin_at = '2020-01-01', dormant_warned_at = now() WHERE email = $1`, [email])
    const session = await signIn(email)
    expect(session.status).toBe(200)
    expect((await api('GET', '/accounts/me', undefined, session)).json.user.email).toBe(email)
    const after = await row(payload, email)
    expect(Date.now() - (after!.last_signin_at as Date).getTime()).toBeLessThan(60_000)
    expect(after!.dormant_warned_at).toBeNull()
  })

  it('leaves marketing consent off unless it is exactly true', async () => {
    for (const marketingConsent of [undefined, false, 'true', 1]) {
      const email = newEmail()
      await signUp(email, { marketingConsent })
      expect(await row(payload, email)).toMatchObject({ marketing_consent: false, marketing_consent_at: null })
    }
  })

  it('stamps consent on the server when it is given or taken back later', async () => {
    const { email, id } = await newAccount(payload)
    const me = await signIn(email)
    await api('PATCH', `/accounts/${id}`, { marketingConsent: true, marketingConsentAt: '2001-01-01T00:00:00.000Z' }, me)
    expect(Date.now() - ((await row(payload, email))!.marketing_consent_at as Date).getTime()).toBeLessThan(60_000)
    await api('PATCH', `/accounts/${id}`, { marketingConsent: false }, me)
    expect(await row(payload, email)).toMatchObject({ marketing_consent: false, marketing_consent_at: null })
  })

  it.each([
    ['under 18', { dateOfBirth: `${new Date().getUTCFullYear() - 17}-01-01` }, 'dateOfBirth'],
    ['an impossible date', { dateOfBirth: '2001-02-29' }, 'dateOfBirth'],
    ['no date of birth', { dateOfBirth: undefined }, 'dateOfBirth'],
    ['a short password', { password: 'x'.repeat(11) }, 'password'],
    ['no name', { name: ' ' }, 'name'],
    ['a bad email', { email: 'nobody' }, 'email'],
    ['an email that is not text', { email: { equals: 'x' } }, 'email'],
    ['no privacy notice', { privacyNotice: undefined }, 'privacyNotice'],
    ['a privacy notice that is not true', { privacyNotice: 'yes' }, 'privacyNotice'],
  ])('refuses %s and stores nothing', async (_, bad, path) => {
    const email = newEmail()
    const res = await signUp(email, bad)
    expect(res.status).toBe(400)
    expect(res.json.errors[0]).toMatchObject({ message: expect.any(String), data: { errors: [{ path, message: expect.any(String) }] } })
    expect(await row(payload, email)).toBeUndefined()
    expect(mail).toEqual([])
  })

  it('a filled trap field gets the normal answer and does nothing', async () => {
    const email = newEmail()
    const real = await signUp(newEmail())
    mail.length = 0
    const bot = await signUp(email, { website: 'https://spam.test.invalid' })
    expect([bot.status, bot.text]).toEqual([real.status, real.text])
    expect(mail).toEqual([])
    expect(await row(payload, email)).toBeUndefined()
  })

  it('signing up again before confirming replaces the first try, so its link and password stop working', async () => {
    const email = newEmail()
    await signUp(email, { name: 'Stranger' })
    await signUp(email, { name: 'Owner', password: NEW_PASSWORD })
    expect(mail.map((m) => m.to)).toEqual([email, email])
    const [first, second] = mail.map(tokenIn)
    expect((await confirm(first, NEW_PASSWORD)).status).toBe(400)
    expect((await confirm(second, NEW_PASSWORD)).status).toBe(200)
    expect((await signIn(email)).status).toBe(401)
    expect((await signIn(email, NEW_PASSWORD)).status).toBe(200)
    expect(await row(payload, email)).toMatchObject({ name: 'Owner' })
  })

  it('a second sign-up cannot set the password of an account that is confirmed at the same moment', async () => {
    const email = newEmail()
    await signUp(email)
    const token = tokenIn(mail[0])
    await api('POST', '/accounts/sign-up', signUpBody(email, { password: NEW_PASSWORD }))
    const real = payload.db.findOne.bind(payload.db)
    const lookup = vi.spyOn(payload.db, 'findOne').mockImplementationOnce(async (args) => {
      const found = await real(args) // still unconfirmed here, confirmed just after
      await confirm(token)
      return found as never
    })
    await settle()
    lookup.mockRestore()
    expect((await signIn(email, NEW_PASSWORD)).status).toBe(401)
    expect((await signIn(email)).status).toBe(200)
  })
})

describe('confirming asks for the password', () => {
  it('a stranger who signs up with your address after you did gets nothing from your click', async () => {
    const email = newEmail()
    await signUp(email)
    await signUp(email, { name: 'Stranger', password: NEW_PASSWORD })
    const newest = tokenIn(mail[1])
    const refused = await confirm(newest) // the owner, with the owner's password
    expect(refused.status).toBe(400)
    expect(refused.json.errors[0].data.errors[0].path).toBe('password')
    expect(await row(payload, email)).toMatchObject({ _verified: false })
    expect((await signIn(email, NEW_PASSWORD)).status).toBe(401)

    await signUp(email) // the way out the message gives
    expect((await confirm(tokenIn(mail[2]))).status).toBe(200)
    expect((await signIn(email)).status).toBe(200)
  })

  it('a sign-up between the password check and the write is not confirmed', async () => {
    const email = newEmail()
    await signUp(email)
    const real = payload.login.bind(payload)
    const login = vi.spyOn(payload, 'login').mockImplementationOnce(async (args) => {
      try {
        return (await real(args)) as never
      } finally {
        await signUp(email, { password: NEW_PASSWORD })
      }
    })
    expect((await confirm(tokenIn(mail[0]))).status).toBe(400)
    login.mockRestore()
    expect(await row(payload, email)).toMatchObject({ _verified: false })
  })

  it('20 wrong passwords lock it, and a right one after fewer clears the count', async () => {
    const locked = newEmail()
    await signUp(locked)
    for (const { status } of await Promise.all(Array.from({ length: 20 }, () => confirm(tokenIn(mail[0]), NEW_PASSWORD)))) expect(status).toBe(400)
    expect((await confirm(tokenIn(mail[0]))).status).toBe(400)
    expect(await row(payload, locked)).toMatchObject({ _verified: false })

    const email = newEmail()
    await signUp(email)
    await confirm(tokenIn(mail[1]), NEW_PASSWORD)
    expect((await confirm(tokenIn(mail[1]))).status).toBe(200)
    expect(Number((await row(payload, email))!.login_attempts)).toBe(0)
  })
})

describe('no form says whether an email has an account', () => {
  // Nothing about the account is read, written or sent until the answer has gone, so neither the answer nor its
  // timing can depend on it.
  it.each(['sign-up', 'resend-confirmation', 'forgot-password'])('%s', async (form) => {
    const confirmed = (await newAccount(payload)).email
    const unconfirmed = (await newAccount(payload, { _verified: false })).email
    const lookups = vi.spyOn(payload.db, 'findOne')
    const answers = []
    for (const email of [newEmail(), confirmed, unconfirmed]) {
      const { status, text, headers } = await api('POST', `/accounts/${form}`, signUpBody(email))
      answers.push({ status, text, headers: [...headers] })
    }
    expect(lookups).not.toHaveBeenCalled()
    expect(mail).toEqual([])
    expect(waiting).toHaveLength(3)
    expect(answers[1]).toEqual(answers[0])
    expect(answers[2]).toEqual(answers[0])
    expect(answers[0].status).toBe(200)
    lookups.mockRestore()
  })

  it('signing up with someone else\'s address and then signing in answers the same whatever the address had', async () => {
    const confirmed = (await newAccount(payload)).email
    const unconfirmed = (await newAccount(payload, { _verified: false })).email
    const answers = []
    for (const email of [newEmail(), unconfirmed, confirmed]) {
      await signUp(email, { password: NEW_PASSWORD })
      const { status, text, setCookie } = await signIn(email, NEW_PASSWORD)
      answers.push({ status, text, setCookie })
    }
    expect(answers[0].status).toBe(401)
    expect(answers[1]).toEqual(answers[0])
    expect(answers[2]).toEqual(answers[0])
  })

  it('a registered person who signs up again gets a fitting email and no change', async () => {
    const { email } = await newAccount(payload)
    const before = await row(payload, email)
    await signUp(email, { name: 'Someone Else', password: NEW_PASSWORD })
    expect(mail).toMatchObject([{ to: email, subject: 'You already have an account' }])
    expect(await row(payload, email)).toEqual(before)
  })

  // test/setup.ts hashes lightly in most other files, so this is what holds the app to the full strength.
  it('stores a password hashed with 600,000 rounds, for accounts and for staff', async () => {
    const people = [await newAccount(payload), await newStaff(payload, 'editor')]
    for (const [i, table] of ['accounts', 'users'].entries()) {
      const { rows } = await payload.db.pool.query(`SELECT salt, hash FROM ${table} WHERE id = $1`, [people[i].id])
      expect(rows[0].hash).toBe(`pbkdf2-sha256-v1:${pbkdf2Sync(PASSWORD, rows[0].salt, 600_000, 32, 'sha256').toString('hex')}`)
    }
  })

  it('sign-in answers the same for an unknown email, a wrong password and a locked account, and hashes each time', async () => {
    const { email } = await newAccount(payload)
    const wrong = await signIn(email, 'wrong-password-123')
    await payload.db.pool.query(`UPDATE accounts SET lock_until = now() + interval '5 minutes' WHERE email = $1`, [email])
    const time = async (who: string) => {
      const start = performance.now()
      const res = await signIn(who, 'wrong-password-123')
      return { status: res.status, text: res.text, ms: performance.now() - start }
    }
    const locked = await time(email)
    const unknown = await time(newEmail())
    expect(wrong.status).toBe(401)
    for (const r of [locked, unknown]) {
      expect([r.status, r.text]).toEqual([wrong.status, wrong.text])
      expect(r.ms).toBeGreaterThan(30) // 600,000 rounds of hashing; without them this takes a few ms
    }
  })
})

it('resend sends the same confirmation link again, and only to an unconfirmed account', async () => {
  const email = newEmail()
  await signUp(email)
  const first = tokenIn(mail[0])
  mail.length = 0
  await api('POST', '/accounts/resend-confirmation', { email: email.toUpperCase() })
  await settle()
  expect(mail).toMatchObject([{ to: email }])
  expect(tokenIn(mail[0])).toBe(first)
  await confirm(first)
  mail.length = 0
  await api('POST', '/accounts/resend-confirmation', { email })
  await api('POST', '/accounts/resend-confirmation', { email: newEmail() })
  await settle()
  expect(mail).toEqual([])
})

describe('forgot and reset password', () => {
  const forgot = async (email: string) => {
    await api('POST', '/accounts/forgot-password', { email })
    await settle()
  }

  it('resets once, ends every session, and cancels a waiting email change', async () => {
    const { email } = await newAccount(payload)
    const old = await signIn(email)
    await api('POST', '/accounts/change-email', { email: newEmail(), currentPassword: PASSWORD }, old)
    await settle()
    const changeToken = tokenIn(mail.find((m) => m.subject === 'Confirm your new email address'))
    mail.length = 0
    await forgot(email)
    expect(mail).toMatchObject([{ to: email, subject: 'Choose a new password' }])
    const token = tokenIn(mail[0])
    const short = await api('POST', '/accounts/reset-password', { token, password: 'x'.repeat(11) })
    expect(short.status).toBe(400)
    const done = await api('POST', '/accounts/reset-password', { token, password: NEW_PASSWORD })
    expect(done.status).toBe(200)
    expect(done.json.token).toBeUndefined()
    expect((await api('POST', '/accounts/reset-password', { token, password: NEW_PASSWORD })).status).toBe(403)
    expect((await api('GET', '/accounts/me', undefined, old)).json.user).toBeNull()
    expect((await signIn(email)).status).toBe(401)
    expect((await signIn(email, NEW_PASSWORD)).status).toBe(200)
    expect((await api('POST', '/accounts/confirm-email-change', { token: changeToken, password: NEW_PASSWORD })).status).toBe(400)
    expect(await row(payload, email)).toMatchObject({ pending_email: null, pending_email_token_hash: null })
  })

  it('refuses an expired link', async () => {
    const { email } = await newAccount(payload)
    await forgot(email)
    await payload.db.pool.query(`UPDATE accounts SET reset_password_expiration = now() - interval '1 second' WHERE email = $1`, [email])
    expect((await api('POST', '/accounts/reset-password', { token: tokenIn(mail[0]), password: NEW_PASSWORD })).status).toBe(403)
  })

  it('sends the confirmation link, not a reset link, to an unconfirmed account', async () => {
    const email = newEmail()
    await signUp(email)
    mail.length = 0
    await forgot(email)
    expect(mail).toMatchObject([{ to: email, subject: 'Confirm your email address' }])
    expect(await row(payload, email)).toMatchObject({ reset_password_token: null })
  })
})

it('locks after 20 wrong passwords for 10 minutes, even for the right password', async () => {
  const { email } = await newAccount(payload)
  for (const { status } of await Promise.all(Array.from({ length: 20 }, () => signIn(email, 'wrong-password-123')))) expect(status).toBe(401)
  expect((await signIn(email)).status).toBe(401)
  const left = ((await row(payload, email))!.lock_until as Date).getTime() - Date.now()
  expect(left).toBeGreaterThan(9 * 60_000)
  expect(left).toBeLessThanOrEqual(10 * 60_000)
  await payload.db.pool.query(`UPDATE accounts SET lock_until = now() - interval '1 second' WHERE email = $1`, [email])
  expect((await signIn(email)).status).toBe(200)
})

describe('change password', () => {
  it('needs the current password, keeps this session and ends the others', async () => {
    const { email } = await newAccount(payload)
    const here = await signIn(email)
    const there = await signIn(email)
    const change = (currentPassword: unknown, newPassword: unknown, session = here) =>
      api('POST', '/accounts/change-password', { currentPassword, newPassword }, session)
    expect((await change('wrong-password-123', NEW_PASSWORD)).status).toBe(400)
    expect((await change(undefined, NEW_PASSWORD)).status).toBe(400)
    expect((await change(PASSWORD, 'x'.repeat(11))).status).toBe(400)
    expect((await change(PASSWORD, NEW_PASSWORD, { ...here, cookie: '' })).status).toBe(401)
    expect((await api('GET', '/accounts/me', undefined, there)).json.user.email).toBe(email)
    expect((await change(PASSWORD, NEW_PASSWORD)).status).toBe(200)
    expect((await api('GET', '/accounts/me', undefined, here)).json.user.email).toBe(email)
    expect((await api('GET', '/accounts/me', undefined, there)).json.user).toBeNull()
    expect((await signIn(email)).status).toBe(401)
    expect((await signIn(email, NEW_PASSWORD)).status).toBe(200)
  })

  it('wrong guesses of the current password count towards the lock-out, and a check leaves no session behind', async () => {
    const { email, id } = await newAccount(payload)
    const me = await signIn(email)
    const sessions = async () => (await payload.db.pool.query('SELECT id FROM accounts_sessions WHERE _parent_id = $1', [id])).rowCount
    expect(await sessions()).toBe(1)
    await api('POST', '/accounts/change-email', { email: newEmail(), currentPassword: PASSWORD }, me)
    expect(await sessions()).toBe(1)
    for (let i = 0; i < 20; i++) {
      await api('POST', '/accounts/change-password', { currentPassword: 'wrong-password-123', newPassword: NEW_PASSWORD }, me)
    }
    const right = await api('POST', '/accounts/change-password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, me)
    expect(right.status).toBe(400)
  })
})

describe('change email', () => {
  const ask = async (email: string, me: { cookie: string }, currentPassword = PASSWORD) => {
    const res = await api('POST', '/accounts/change-email', { email, currentPassword }, me)
    await settle()
    return res
  }
  const confirm = (token: string) => api('POST', '/accounts/confirm-email-change', { token, password: PASSWORD })

  it('moves only after the link sent to the new address is used, once, and tells the old address', async () => {
    const { email: old } = await newAccount(payload)
    const next = newEmail()
    const me = await signIn(old)
    expect((await ask(next, me, 'wrong-password-123')).status).toBe(400)
    expect(mail).toEqual([])
    expect((await ask(` ${next.toUpperCase()}`, me)).status).toBe(200)
    expect(mail.map((m) => [m.to, m.subject])).toEqual([
      [old, 'A change of email address was requested'],
      [next, 'Confirm your new email address'],
    ])
    const token = tokenIn(mail[1])
    expect(mail[0].html).not.toContain(token)
    const waitingRow = await row(payload, old)
    expect(waitingRow).toMatchObject({ pending_email: next })
    expect(waitingRow!.pending_email_token_hash).not.toBe(token)

    await api('POST', '/accounts/forgot-password', { email: old })
    await settle()
    const oldReset = tokenIn(mail[2])
    mail.length = 0
    const [a, b] = await Promise.all([confirm(token), confirm(token)])
    expect([a.status, b.status].sort()).toEqual([200, 400])
    await settle()
    expect(mail).toMatchObject([{ to: old, subject: 'Your email address was changed' }])
    expect(await row(payload, next)).toMatchObject({ pending_email: null, pending_email_token_hash: null, pending_email_expires_at: null })
    expect((await signIn(old)).status).toBe(401)
    expect((await signIn(next)).status).toBe(200)
    expect((await api('POST', '/accounts/reset-password', { token: oldReset, password: NEW_PASSWORD })).status).toBe(403)
  })

  it('refuses an expired or made-up link', async () => {
    const { email } = await newAccount(payload)
    await ask(newEmail(), await signIn(email))
    await payload.db.pool.query(`UPDATE accounts SET pending_email_expires_at = now() - interval '1 second' WHERE email = $1`, [email])
    expect((await confirm(tokenIn(mail[1]))).status).toBe(400)
    for (const bad of ['', 'x', null, { like: '%' }]) expect((await confirm(bad as string)).status).toBe(400)
    expect(await row(payload, email)).toBeDefined()
  })

  it('answers the same when the new address already has an account, and tells that person', async () => {
    const taken = (await newAccount(payload, { name: 'Other Person' })).email
    const { email } = await newAccount(payload)
    const me = await signIn(email)
    const free = await ask(newEmail(), me)
    mail.length = 0
    const used = await ask(taken, me)
    expect([used.status, used.text]).toEqual([free.status, free.text])
    expect(mail.find((m) => m.to === taken)?.subject).toBe('You already have an account')
    expect((await api('GET', '/accounts/me', undefined, me)).json.user.pendingEmail).toBe(taken)
  })

  it('keeps both accounts as they are when the address is taken before the link is used', async () => {
    const { email } = await newAccount(payload)
    const next = newEmail()
    await ask(next, await signIn(email))
    const token = tokenIn(mail[1])
    const other = await newAccount(payload, { email: next })
    expect((await confirm(token)).status).toBe(400)
    expect(await row(payload, next)).toMatchObject({ id: other.id })
    expect(await row(payload, email)).toMatchObject({ pending_email: null, pending_email_token_hash: null })
  })
})

describe('form limit', () => {
  it.each(['sign-up', 'resend-confirmation', 'forgot-password'])('%s: 10 an hour from one address, then 429', async (form) => {
    const ip = '10.1.2.3'
    await payload.db.pool.query('DELETE FROM form_rate')
    const send = (from: string, headers = {}) => api('POST', `/accounts/${form}`, signUpBody(newEmail()), { ip: from, headers })
    for (let i = 0; i < 10; i++) expect((await send(ip)).status).toBe(200)
    const refused = await send(ip, { 'x-forwarded-for': '10.9.9.9', 'x-real-ip': '10.9.9.9' })
    expect(refused.status).toBe(429)
    expect(refused.json).toEqual({ errors: [{ message: expect.any(String) }] })
    expect((await send('10.1.2.4')).status).toBe(200)
    expect(waiting).toHaveLength(11)
  })

  it('change-email: 10 an hour for one account', async () => {
    const { email } = await newAccount(payload)
    const me = await signIn(email)
    const ask = () => api('POST', '/accounts/change-email', { email: newEmail(), currentPassword: PASSWORD }, me)
    for (let i = 0; i < 10; i++) expect((await ask()).status).toBe(200)
    expect((await ask()).status).toBe(429)
  })

  it('counts every one of many calls at the same moment, and stores no address', async () => {
    await payload.db.pool.query('DELETE FROM form_rate')
    const req = { payload, headers: new Headers({ 'x-vercel-forwarded-for': '10.4.4.4' }) }
    const results = await Promise.all(Array.from({ length: 25 }, () => overLimit(req, 'test')))
    expect(results.filter(Boolean)).toHaveLength(15)
    const { rows } = await payload.db.pool.query('SELECT key_hash, count FROM form_rate')
    expect(rows).toEqual([{ key_hash: expect.stringMatching(/^[0-9a-f]{64}$/), count: 25 }])
  })
})
