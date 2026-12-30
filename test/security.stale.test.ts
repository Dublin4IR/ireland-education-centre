import { createHash } from 'node:crypto'
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { newAccount } from './accounts.helpers'
import { offering, staffBrowser } from './applications.helpers'
import { correct, corrections, dayOf } from './birthDate.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser, code, PASSWORD, SECRET } from './http'
import { during, watchHash } from './signIn.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// Payload's login, refresh, logout, lock-out and update read a whole login row and write all of it back later.
// Here something else really happens in between: each test stops the first request at its write, runs the second
// one to the end, then lets the first go on. No timing is involved.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1') // each browser has its own address, so the sign-in limit of one address stays out of the way
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
afterEach(() => vi.restoreAllMocks())

const NEW_PASSWORD = 'another-fake-password-2'
const WRONG = 'wrong-password-123'
type Slug = 'users' | 'accounts'
type Write = Parameters<Payload['db']['updateOne']>[0]
type Step = { at: (write: Write) => boolean; run: () => Promise<unknown> }

const wholeRow = ({ data }: Write) => 'hash' in data && 'sessions' in data

// Runs `request`; each step runs once, just before the first write it matches.
const interrupted = async <T>(request: () => Promise<T>, ...steps: Step[]): Promise<T> => {
  const real = payload.db.updateOne
  const left = [...steps]
  const spy = vi.spyOn(payload.db, 'updateOne').mockImplementation(async (write) => {
    if (left[0]?.at(write)) await left.shift()!.run()
    return real.call(payload.db, write)
  })
  const result = await request()
  spy.mockRestore()
  expect(left, 'the race did not happen').toEqual([])
  return result
}

const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
// Without the columns every sign-in or save may touch.
const stored = async (slug: Slug, id: string) => {
  const [row] = await q(`SELECT * FROM ${slug} WHERE id = $1`, [id])
  for (const volatile of ['updated_at', 'last_signin_at', 'dormant_warned_at', 'login_attempts', 'lock_until']) delete row[volatile]
  return row as Record<string, unknown>
}
const sessions = async (slug: Slug, id: string): Promise<string[]> =>
  (await q(`SELECT id FROM ${slug}_sessions WHERE _parent_id = $1 ORDER BY id`, [id])).map((r) => r.id)

const newPerson = async (slug: Slug) => {
  const { id, email } = slug === 'users' ? await newStaff(payload, 'editor') : await newAccount(payload)
  const login = (password = PASSWORD, b = new Browser()) => b.send('POST', `/${slug}/login`, { email, password })
  const signedIn = async () => {
    const b = new Browser()
    expect((await login(PASSWORD, b)).status).toBe(200)
    return b
  }
  const me = async (b: Browser) => (await b.send('GET', `/${slug}/me`)).body.user?.id ?? null
  const token = await payload.forgotPassword({ collection: slug, data: { email }, disableEmail: true })
  const reset = async () =>
    expect((await new Browser().send('POST', `/${slug}/reset-password`, { token, password: NEW_PASSWORD })).status).toBe(200)
  return { id, email, login, signedIn, me, reset }
}
const refresh = (slug: Slug, b: Browser) => b.send('POST', `/${slug}/refresh-token`)
const logout = (slug: Slug, b: Browser, all = false) => b.send('POST', `/${slug}/logout${all ? '?allSessions=true' : ''}`)

describe.each(['users', 'accounts'] as const)('%s', (slug) => {
  it.each(['login', 'refresh', 'logout', 'profile save', 'bulk profile save', 'last wrong password'])(
    'a %s that started before a password reset cannot undo it',
    async (what) => {
      const p = await newPerson(slug)
      const old = await p.signedIn()
      // Staff may save their own row only after the 2-step login.
      if (slug === 'users' && what.includes('save')) await old.send('POST', '/setup-totp', { secret: SECRET, token: code() })
      let after: Record<string, unknown> = {}
      let alive: string[] = []
      const reset: Step = {
        at: wholeRow,
        run: async () => {
          await p.reset()
          after = await stored(slug, p.id)
          alive = await sessions(slug, p.id)
        },
      }
      const requests: Record<string, () => Promise<{ status: number }>> = {
        login: () => p.login(),
        refresh: () => refresh(slug, old),
        logout: () => logout(slug, old),
        'profile save': () => old.send('PATCH', `/${slug}/${p.id}`, { name: 'Renamed' }),
        'bulk profile save': () => old.send('PATCH', `/${slug}?where[id][equals]=${p.id}`, { name: 'Renamed' }),
        // Two that cross, the 19th and the 20th: this is when the lock is set. The reset lands while one is being checked.
        'last wrong password': async () => {
          const race = during(String((await stored(slug, p.id)).salt), reset.run)
          const [answer] = await Promise.all([p.login(WRONG), p.login(WRONG)])
          watchHash(undefined)
          expect(race.ran, 'the race did not happen').toBe(true)
          return answer
        },
      }
      if (what === 'last wrong password') for (let i = 0; i < 18; i++) await p.login(WRONG)
      const { status } = await interrupted(requests[what], ...(what === 'last wrong password' ? [] : [reset]))

      expect(await stored(slug, p.id)).toEqual(after)
      // A logout from the only session it knew of ends every session, so also the new one: never too few.
      expect(await sessions(slug, p.id)).toEqual(what === 'logout' ? [] : alive)
      expect(alive).toHaveLength(1) // the one the reset itself opened
      expect(await p.me(old)).toBeNull()
      expect((await p.login()).status).toBe(401)
      if (what === 'last wrong password') await q(`UPDATE ${slug} SET lock_until = NULL, login_attempts = 0 WHERE id = $1`, [p.id])
      expect((await p.login(NEW_PASSWORD)).status).toBe(200)
      if (what === 'login' || what === 'last wrong password') expect(status).toBe(401)
    },
  )

  it('a late login with the old password gets the same answer as a wrong password, and no cookie', async () => {
    const p = await newPerson(slug)
    const late = new Browser()
    const refused = await interrupted(() => p.login(PASSWORD, late), { at: wholeRow, run: p.reset })
    expect(refused).toEqual(await p.login(WRONG))
    expect([...late.jar.keys()].filter((k) => k.endsWith('-token'))).toEqual([])
  })

  it('a login waits for a password change that is being saved, then is refused', async () => {
    const p = await newPerson(slug)
    const c = await payload.db.pool.connect()
    try {
      const { pid } = (await c.query('SELECT pg_backend_pid() AS pid')).rows[0]
      await c.query('BEGIN')
      await c.query(`UPDATE ${slug} SET hash = 'changed' WHERE id = $1`, [p.id])
      const late = p.login()
      const waits = async () => (await q('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid])).length > 0
      await vi.waitUntil(waits, { timeout: 10_000, interval: 20 })
      await c.query('COMMIT')
      expect((await late).status).toBe(401)
    } finally {
      c.release()
    }
    expect(await sessions(slug, p.id)).toEqual([])
    expect((await stored(slug, p.id)).hash).toBe('changed')
  })

  it('a login with the old password that lands inside a password change does not survive it', async () => {
    const p = await newPerson(slug)
    const thief = new Browser()
    await interrupted(
      () => payload.update({ collection: slug, id: p.id, data: { password: NEW_PASSWORD } }),
      { at: wholeRow, run: async () => expect((await p.login(PASSWORD, thief)).status).toBe(200) },
    )
    expect(await sessions(slug, p.id)).toEqual([])
    expect(await p.me(thief)).toBeNull()
    expect((await p.login()).status).toBe(401)
  })

  it('a reset link asked for inside a password change does not survive it', async () => {
    const p = await newPerson(slug)
    let link = ''
    await interrupted(
      () => payload.update({ collection: slug, id: p.id, data: { password: NEW_PASSWORD, resetPasswordToken: null } }),
      {
        at: wholeRow,
        run: async () => void (link = await payload.forgotPassword({ collection: slug, data: { email: p.email }, disableEmail: true })),
      },
    )
    expect((await new Browser().send('POST', `/${slug}/reset-password`, { token: link, password: PASSWORD })).status).toBe(403)
  })

  it('two password changes at once: the second is told to reload', async () => {
    const p = await newPerson(slug)
    const change = () => payload.update({ collection: slug, id: p.id, data: { password: 'a-third-fake-password-3' } })
    await expect(interrupted(change, { at: wholeRow, run: p.reset })).rejects.toMatchObject({ status: 409 })
    expect((await p.login(NEW_PASSWORD)).status).toBe(200)
  })

  it.each([false, true])('a refresh or login cannot bring back a session that a logout ended (all sessions: %s)', async (all) => {
    const p = await newPerson(slug)
    const [a, b] = [await p.signedIn(), await p.signedIn()]
    const late = await interrupted(() => refresh(slug, a), { at: wholeRow, run: () => logout(slug, a, all) })
    expect(late.status).toBe(401)
    expect(await sessions(slug, p.id)).toHaveLength(all ? 0 : 1)
    expect(await p.me(b)).toBe(all ? null : p.id)

    const c = await p.signedIn()
    const fresh = new Browser()
    await interrupted(() => p.login(PASSWORD, fresh), { at: wholeRow, run: () => logout(slug, c, all) })
    expect(await p.me(fresh)).toBe(p.id)
    expect(await p.me(c)).toBeNull()
  })

  it('two logins at once both keep their session, also while a third device refreshes or logs out', async () => {
    const p = await newPerson(slug)
    const [a, b, c, d] = [new Browser(), new Browser(), await p.signedIn(), await p.signedIn()]
    await interrupted(() => p.login(PASSWORD, a), { at: wholeRow, run: () => p.login(PASSWORD, b) })
    await interrupted(() => refresh(slug, c), { at: wholeRow, run: () => p.login(PASSWORD, d) })
    for (const browser of [a, b, c, d]) expect(await p.me(browser)).toBe(p.id)
    const e = new Browser()
    await interrupted(() => logout(slug, c), { at: wholeRow, run: () => p.login(PASSWORD, e) })
    expect(await p.me(c)).toBeNull()
    for (const browser of [a, b, d, e]) expect(await p.me(browser)).toBe(p.id)
  })

  it('a refresh cannot lift a lock or lower the count of wrong passwords', async () => {
    const p = await newPerson(slug)
    const b = await p.signedIn()
    const guess = (n: number) => async () => {
      for (let i = 0; i < n; i++) await p.login(WRONG)
    }
    expect((await interrupted(() => refresh(slug, b), { at: wholeRow, run: guess(19) })).status).toBe(200)
    const locked = async () => (await q(`SELECT lock_until > now() AS locked FROM ${slug} WHERE id = $1`, [p.id]))[0].locked
    expect(await locked()).not.toBe(true)
    expect((await interrupted(() => refresh(slug, b), { at: wholeRow, run: guess(1) })).status).toBe(200)
    expect((await p.login()).status).toBe(401)
    expect(await locked()).toBe(true)
  })

  it('login, refresh, logout and logout of all sessions work, and refresh makes the session longer', async () => {
    const p = await newPerson(slug)
    const [a, b, c] = [await p.signedIn(), await p.signedIn(), await p.signedIn()]
    await q(`UPDATE ${slug}_sessions SET expires_at = now() + interval '1 minute' WHERE _parent_id = $1`, [p.id])
    expect((await refresh(slug, a)).status).toBe(200)
    const left = await q(`SELECT expires_at > now() + interval '1 hour' AS long FROM ${slug}_sessions WHERE _parent_id = $1 ORDER BY long`, [p.id])
    expect(left).toEqual([{ long: false }, { long: false }, { long: true }])
    expect((await logout(slug, b)).status).toBe(200)
    expect([await p.me(a), await p.me(b), await p.me(c)]).toEqual([p.id, null, p.id])
    expect((await logout(slug, a, true)).status).toBe(200)
    expect(await sessions(slug, p.id)).toEqual([])
  })
})

describe('accounts: email change and profile', () => {
  const hash = (token: string) => createHash('sha256').update(token).digest('hex')
  const askForEmail = async (id: string) => {
    const [token, next] = [crypto.randomUUID(), `s-${crypto.randomUUID()}@test.invalid`]
    await q(
      `UPDATE accounts SET pending_email = $2, pending_email_token_hash = $3, pending_email_expires_at = now() + interval '1 hour' WHERE id = $1`,
      [id, next, hash(token)],
    )
    return { next, confirm: () => new Browser().send('POST', '/accounts/confirm-email-change', { token, password: PASSWORD }) }
  }
  const late = {
    login: (p: Awaited<ReturnType<typeof newPerson>>) => p.login(),
    refresh: (_: unknown, b: Browser) => refresh('accounts', b),
    logout: (_: unknown, b: Browser) => logout('accounts', b),
  }

  it.each([
    ['login', 401],
    ['refresh', 200],
    ['logout', 200],
  ] as const)('a %s cannot undo an email change', async (what, status) => {
    const p = await newPerson('accounts')
    const b = await p.signedIn()
    const { next, confirm } = await askForEmail(p.id)
    let after = {}
    const res = await interrupted(() => late[what](p, b), {
      at: wholeRow,
      run: async () => {
        await confirm()
        after = await stored('accounts', p.id)
      },
    })
    expect(after).toMatchObject({ email: next, pending_email: null, pending_email_token_hash: null, reset_password_token: null })
    expect(await stored('accounts', p.id)).toEqual(after)
    expect(res.status).toBe(status)
  })

  it.each(['login', 'refresh', 'logout'] as const)('a %s keeps a new email request and a profile edit', async (what) => {
    const p = await newPerson('accounts')
    const [b, other] = [await p.signedIn(), await p.signedIn()]
    const edit = { name: 'New Name', phone: '+353 1 000 0000', country: 'Ireland', levelWanted: 'master', intakeWanted: '2027', marketingConsent: true }
    let after = {}
    const res = await interrupted(() => late[what](p, b), {
      at: wholeRow,
      run: async () => {
        await askForEmail(p.id)
        expect((await other.send('PATCH', `/accounts/${p.id}`, edit)).status).toBe(200)
        after = await stored('accounts', p.id)
      },
    })
    expect(after).toMatchObject({ name: 'New Name', level_wanted: 'master', marketing_consent: true, pending_email: expect.any(String) })
    expect(await stored('accounts', p.id)).toEqual(after)
    expect(res.status).toBe(200)
  })

  it('a reset link of the old address cannot finish once the email has changed', async () => {
    const p = await newPerson('accounts')
    const { next, confirm } = await askForEmail(p.id)
    const token = (await stored('accounts', p.id)).reset_password_token
    const res = await interrupted(() => new Browser().send('POST', '/accounts/reset-password', { token, password: NEW_PASSWORD }), {
      at: wholeRow,
      run: confirm,
    })
    expect(res.status).toBe(409)
    expect((await stored('accounts', p.id)).email).toBe(next)
    expect((await new Browser().send('POST', '/accounts/login', { email: next, password: PASSWORD })).status).toBe(200)
  })

  // The thief has the old password and an open session; the owner's reset lands while that password is being checked.
  it.each([
    ['/accounts/change-password', { newPassword: 'the-thiefs-password-9' }],
    ['/accounts/change-email', { email: 'thief@test.invalid' }],
  ])('%s cannot undo a password reset that lands during its password check', async (path, body) => {
    const p = await newPerson('accounts')
    const thief = await p.signedIn()
    const race = during(String((await stored('accounts', p.id)).salt), p.reset)
    const { status } = await thief.send('POST', path, { currentPassword: PASSWORD, ...body })
    watchHash(undefined)
    expect(race.ran, 'the race did not happen').toBe(true)
    expect([400, 409]).toContain(status)
    expect((await stored('accounts', p.id)).pending_email).toBeNull()
    expect((await p.login(NEW_PASSWORD)).status).toBe(200)
  })

  it('two edits of different fields at once are both kept', async () => {
    const p = await newPerson('accounts')
    const b = await p.signedIn()
    await interrupted(() => b.send('PATCH', `/accounts/${p.id}`, { phone: '1111111' }), {
      at: wholeRow,
      run: () => b.send('PATCH', `/accounts/${p.id}`, { country: 'Nepal' }),
    })
    expect((await b.send('PATCH', `/accounts/${p.id.toUpperCase()}`, { name: 'Renamed' })).status).toBe(200)
    expect(await stored('accounts', p.id)).toMatchObject({ phone: '1111111', country: 'Nepal', name: 'Renamed' })
  })
})

describe('accounts: a date of birth that an Admin corrected meanwhile (B6)', () => {
  let admin: Awaited<ReturnType<typeof staffBrowser>>
  beforeAll(async () => {
    admin = await staffBrowser(payload, 'admin')
  })
  it.each(['login', 'refresh', 'logout', 'profile save', 'bulk profile save', 'new password', 'reset password'])('a %s that began before it leaves the new date, and still works', async (what) => {
    const p = await newPerson('accounts')
    const b = await p.signedIn()
    const [{ id: application }] = await q(
      `INSERT INTO applications (status, student_id, offering_id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, submitted_at)
       SELECT 'sent_to_iec', id, $2, name, email, 'P', 'C', 'C', 9, 2028, now() FROM accounts WHERE id = $1 RETURNING id`, [p.id, await offering(payload)])
    const old = '2000-01-31T00:00:00.000Z' // a page that sends the old date along changes nothing by it
    const requests: Record<string, () => Promise<unknown>> = {
      login: async () => expect((await p.login()).status).toBe(200),
      refresh: async () => expect((await refresh('accounts', b)).status).toBe(200),
      logout: async () => expect((await logout('accounts', b)).status).toBe(200),
      'profile save': async () => expect((await b.send('PATCH', `/accounts/${p.id}`, { phone: '1111111', dateOfBirth: old })).status).toBe(200),
      'bulk profile save': async () => expect((await b.send('PATCH', `/accounts?where[id][equals]=${p.id}`, { phone: '1111111', dateOfBirth: old })).status).toBe(200),
      'new password': async () => expect((await b.send('POST', '/accounts/change-password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(200),
      'reset password': p.reset,
    }
    await interrupted(requests[what], { at: wholeRow, run: async () => expect((await correct(admin, application, '2000-01-31', '2000-01-13')).status).toBe(200) })
    expect(await dayOf(payload, p.id)).toBe('2000-01-13')
    expect(await corrections(payload, application)).toHaveLength(1)
    if (what.includes('save')) expect((await stored('accounts', p.id)).phone).toBe('1111111')
  })
})

describe('staff: role, deactivation and 2-step', () => {
  it.each(['login', 'refresh', 'logout'])('a %s cannot undo a deactivation, a new role or a 2-step reset', async (what) => {
    const changes = [
      { data: { role: 'sales' as const }, column: 'role', value: 'sales', kept: 1 },
      { data: { totpSecret: null, sessions: [] }, column: 'totp_secret', value: null, kept: 0 },
      { data: { deactivatedAt: new Date().toISOString() }, column: 'deactivated_at', value: expect.any(Date), kept: 0 },
    ]
    for (const { data, column, value, kept } of changes) {
      const p = await newPerson('users')
      const b = await p.signedIn()
      await payload.update({ collection: 'users', id: p.id, data: { totpSecret: SECRET } })
      const request = { login: () => p.login(), refresh: () => refresh('users', b), logout: () => logout('users', b) }[what]!
      await interrupted<unknown>(request, { at: wholeRow, run: () => payload.update({ collection: 'users', id: p.id, data }) })
      expect((await stored('users', p.id))[column]).toEqual(value)
      expect(await sessions('users', p.id), column).toHaveLength(what === 'logout' ? 0 : kept)
    }
  })
})
