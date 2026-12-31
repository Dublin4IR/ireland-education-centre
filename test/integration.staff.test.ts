import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { inspect } from 'node:util'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { logger } from '../src/logger'
import { newStaff, payloadInstance } from './helpers'
import { Browser, code, PASSWORD, SECRET } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: () => undefined })) // no emails here

let payload: Payload
let parked: string[] = []
type Person = Awaited<ReturnType<typeof newStaff>>
let admins: Person[]
let boss: Browser

const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
// Raw writes to the guarded columns need the same switch the staff rules use.
const guarded = async (text: string, values: unknown[]) => {
  const c = await payload.db.pool.connect()
  try {
    await c.query(`BEGIN`)
    await c.query(`SET LOCAL iec.staff_change = 'on'`)
    const { rows } = await c.query(text, values)
    await c.query('COMMIT')
    return rows
  } finally {
    c.release()
  }
}
const row = async (id: string) =>
  (await q(`SELECT role, deactivated_at, totp_secret, (SELECT count(*)::int FROM users_sessions s WHERE s._parent_id = u.id) AS sessions
            FROM users u WHERE id = $1`, [id]))[0]
const off = (id: string, by = boss) => by.send('PATCH', `/users/${id}`, { deactivatedAt: '2001-01-01T00:00:00.000Z' })

beforeAll(async () => {
  payload = await payloadInstance()
  vi.stubEnv('VERCEL', '1') // each browser has its own address, so the sign-in limit of one address stays out of the way
  // Admins from other tests or a local setup would count as the two that must remain: parked, and put back at the end.
  parked = (await guarded(`UPDATE users SET deactivated_at = now() WHERE role = 'admin' AND deactivated_at IS NULL RETURNING id`, [])).map((r) => r.id)
})
beforeEach(async () => {
  await guarded(`UPDATE users SET deactivated_at = now() WHERE role = 'admin' AND deactivated_at IS NULL`, [])
  admins = [await newStaff(payload, 'admin'), await newStaff(payload, 'admin'), await newStaff(payload, 'admin')]
  boss = new Browser()
  expect((await boss.enrol(admins[0].email)).body).toEqual({ ok: true })
})
afterAll(async () => {
  await guarded(`UPDATE users SET deactivated_at = now() WHERE role = 'admin' AND deactivated_at IS NULL`, [])
  await guarded(`UPDATE users SET deactivated_at = NULL WHERE id = ANY($1)`, [parked])
  await payload.destroy()
})

describe('passwords', () => {
  const SHORT = 'elevenchars'

  it('refuses 11 characters on create, update, bulk update and reset, and takes 12', async () => {
    const u = await newStaff(payload, 'editor')
    const data = { name: 'n', role: 'editor', email: `${crypto.randomUUID()}@test.invalid` }
    expect((await boss.send('POST', '/users', { ...data, password: SHORT })).status).toBe(400)
    expect((await boss.send('PATCH', `/users/${u.id}`, { password: SHORT })).status).toBe(400)
    expect((await boss.send('PATCH', `/users?where[id][equals]=${u.id}`, { password: SHORT })).status).toBe(400)
    expect((await boss.send('PATCH', `/users/${u.id}`, { password: `${SHORT}         ` })).status).toBe(400) // padded with spaces
    expect((await boss.send('PATCH', `/users/${u.id}`, { password: ['a'.repeat(20)] })).status).toBe(400) // not text

    const token = await payload.forgotPassword({ collection: 'users', data: { email: u.email }, disableEmail: true })
    const refused = await new Browser().send('POST', '/users/reset-password', { token, password: SHORT })
    expect(refused).toMatchObject({ status: 400, body: { errors: [{ data: { errors: [{ path: 'password' }] } }] } })
    expect((await new Browser().login(u.email)).status).toBe(200) // the old password still stands
    expect((await new Browser().send('POST', '/users/reset-password', { token, password: 'twelve-chars' })).status).toBe(200)
    expect((await new Browser().login(u.email, 'twelve-chars')).status).toBe(200)
  })

  it('the first person ever needs 12 characters too, and is always an Admin', async () => {
    const handler = payload.collections.users.config.endpoints
    if (!handler) throw new Error('no endpoints')
    const first = handler.find((e) => e.path === '/first-register')!
    const attempt = async (password: string) => {
      // Emptied and filled inside one transaction that is rolled back, so nothing real is touched.
      const transactionID = (await payload.db.beginTransaction())!
      try {
        const tx = (payload.db as unknown as PostgresAdapter).sessions[transactionID].db
        await tx.execute('DELETE FROM users')
        const req = await createLocalReq({}, payload)
        const data = { name: 'first', role: 'editor', email: 'first@test.invalid', password }
        Object.assign(req, { transactionID, data, url: 'http://localhost/api/users/first-register', routeParams: { collection: 'users' } })
        const rows = async () => (await tx.execute('SELECT 1 FROM totp_reset_log')).rowCount
        const before = await rows()
        const answer = await (await first.handler(req)).json()
        expect(await rows(), 'nobody made them, so nothing is logged (L7)').toBe(before)
        return answer
      } finally {
        await payload.db.rollbackTransaction(transactionID)
      }
    }
    await expect(attempt(SHORT)).rejects.toThrow(/password/i)
    expect((await attempt(PASSWORD)).user.role).toBe('admin')
  })

  it('locks the login for 10 minutes after 20 wrong passwords, even for the right one', async () => {
    const u = await newStaff(payload, 'sales')
    for (let i = 0; i < 20; i++) expect((await new Browser().login(u.email, 'wrong-password-9')).status).toBe(401)
    expect((await new Browser().login(u.email)).status).toBe(401)
    const [{ minutes }] = await q(`SELECT extract(epoch FROM lock_until - now()) / 60 AS minutes FROM users WHERE id = $1`, [u.id])
    expect(Number(minutes)).toBeGreaterThan(9)
    expect(Number(minutes)).toBeLessThanOrEqual(10)
  })
})

describe('deactivation', () => {
  it('ends every session at once, clears 2-step, refuses login and reset, and can be undone', async () => {
    const u = await newStaff(payload, 'adviser')
    const theirs = new Browser()
    await theirs.enrol(u.email)
    expect(await theirs.strategy()).toBe('totp')
    const token = await payload.forgotPassword({ collection: 'users', data: { email: u.email }, disableEmail: true })

    const res = await off(u.id)
    expect(res.status).toBe(200)
    expect(new Date(res.body.doc.deactivatedAt).getFullYear()).toBeGreaterThan(2001) // the server's time, not the one sent
    expect(await row(u.id)).toMatchObject({ totp_secret: null, sessions: 0 })

    expect(await theirs.strategy()).toBeNull()
    expect((await theirs.send('POST', '/users/refresh-token')).status).toBe(403)
    const refused = await new Browser().login(u.email)
    const wrong = await new Browser().login(u.email, 'wrong-password-9')
    expect(refused).toEqual(wrong) // gives nothing away
    expect((await new Browser().send('POST', '/users/reset-password', { token, password: PASSWORD })).status).toBe(403)

    expect((await boss.send('PATCH', `/users/${u.id}`, { deactivatedAt: null, password: 'a-new-fake-password-2' })).status).toBe(200)
    expect(await theirs.strategy()).toBeNull() // old sessions do not come back
    expect((await new Browser().login(u.email, 'a-new-fake-password-2')).status).toBe(200)
  })

  it('only an Admin with 2-step passed can set or clear it', async () => {
    const u = await newStaff(payload, 'sales')
    for (const role of ['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const) {
      const other = await newStaff(payload, role)
      const b = new Browser()
      await b.enrol(other.email)
      expect((await off(u.id, b)).status, role).toBe(403)
      await off(other.id, b) // their own row is theirs to edit, this field is not
      expect((await row(other.id)).deactivated_at, role).toBeNull()
    }
    const passwordOnly = new Browser()
    await passwordOnly.login(admins[1].email)
    expect((await off(u.id, passwordOnly)).status).toBe(403)
    expect((await off(u.id, new Browser())).status).toBe(403)
    expect((await row(u.id)).deactivated_at).toBeNull()
  })

  it('a login that started before it cannot undo it', async () => {
    const u = await newStaff(payload, 'editor')
    const before = await payload.db.findOne({ collection: 'users', where: { id: { equals: u.id } } })
    await off(u.id)
    // What Payload's login, refresh and logout do: write the whole row they read earlier.
    await expect(payload.db.updateOne({ collection: 'users', id: u.id, data: before as never })).rejects.toThrow()
    expect((await row(u.id)).deactivated_at).not.toBeNull()

    for (let i = 0; i < 3; i++) {
      const v = await newStaff(payload, 'editor')
      const logins = Array.from({ length: 6 }, (_, n) =>
        new Promise((r) => setTimeout(r, n * 15)).then(() => new Browser().login(v.email)),
      )
      await new Promise((r) => setTimeout(r, 60))
      expect((await off(v.id)).status).toBe(200)
      await Promise.all(logins)
      expect(await row(v.id)).toMatchObject({ deactivated_at: expect.any(Date), sessions: 0 })
    }
  })
})

it('two changes to the same person at once: the second is told to reload', async () => {
  const u = await newStaff(payload, 'editor')
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    await c.query(`SET LOCAL iec.staff_change = 'on'`)
    await c.query(`UPDATE users SET role = 'sales' WHERE id = $1`, [u.id])
    const second = off(u.id) // reads the old role, then waits for the row
    await new Promise((r) => setTimeout(r, 300))
    await c.query('COMMIT')
    expect(await second).toMatchObject({ status: 409, body: { errors: [{ message: expect.stringMatching(/Reload/) }] } })
  } finally {
    c.release()
  }
  expect(await row(u.id)).toMatchObject({ role: 'sales', deactivated_at: null })
})

describe('at least two active Admins', () => {
  it('refuses the change that would leave one, by deactivation or by role', async () => {
    expect((await off(admins[2].id)).status).toBe(200)
    const res = await off(admins[1].id)
    expect(res).toMatchObject({ status: 400, body: { errors: [{ message: 'At least two active Admins must remain.' }] } })
    expect((await boss.send('PATCH', `/users/${admins[1].id}`, { role: 'editor' })).status).toBe(400)
    expect((await boss.send('PATCH', `/users/${admins[0].id}`, { role: 'editor' })).status).toBe(400) // not even themselves
    // With a third Admin back, it works, and a deactivated Admin does not count.
    expect((await boss.send('PATCH', `/users/${admins[2].id}`, { deactivatedAt: null, password: 'a-new-fake-password-2' })).status).toBe(200)
    expect((await boss.send('PATCH', `/users/${admins[1].id}`, { role: 'editor' })).status).toBe(200)
  })

  it('a bulk update cannot go under two either', async () => {
    const ids = admins.map((a) => a.id).join(',')
    for (const data of [{ role: 'editor' }, { deactivatedAt: '2001-01-01T00:00:00.000Z' }]) {
      const res = await boss.send('PATCH', `/users?where[id][in]=${ids}`, data)
      expect(res).toMatchObject({ status: 400, body: { errors: [{ message: 'Change role or access for one person at a time.' }] } })
    }
    expect(await q(`SELECT 1 FROM users WHERE role = 'admin' AND deactivated_at IS NULL`)).toHaveLength(3)
  })

  it('holds when two requests run at the same time', async () => {
    for (let i = 0; i < 5; i++) {
      const results = await Promise.all([off(admins[1].id), boss.send('PATCH', `/users/${admins[2].id}`, { role: 'editor' })])
      expect(results.map((r) => r.status).sort()).toEqual([200, 400])
      expect(await q(`SELECT 1 FROM users WHERE role = 'admin' AND deactivated_at IS NULL`)).toHaveLength(2)
      await guarded(`UPDATE users SET role = 'admin', deactivated_at = NULL WHERE id = ANY($1)`, [admins.map((a) => a.id)])
    }
  })
})

describe('reset 2-step', () => {
  const reset = (by: Browser, id: string) => by.send('POST', `/users/${id}/reset-2fa`)
  const logged = (id: string) => q(`SELECT user_id, reset_by, at FROM totp_reset_log WHERE user_id = $1`, [id])

  it('clears the secret and sessions, is logged, and makes the person enrol again', async () => {
    const u = await newStaff(payload, 'adviser')
    const theirs = new Browser()
    await theirs.enrol(u.email)
    const oldCookie = theirs.jar.get('payload-totp')!

    const { status, body } = await reset(boss, u.id)
    expect({ status, body }).toEqual({ status: 200, body: { message: '2-step login reset.', password: expect.any(String) } })
    expect(await row(u.id)).toMatchObject({ totp_secret: null, sessions: 0, deactivated_at: null })
    const entry = { user_id: u.id, reset_by: admins[0].id, at: expect.any(Date) }
    expect(await logged(u.id)).toEqual([entry, entry]) // the code and the password
    expect(await theirs.strategy()).toBeNull()

    // The old browser still holds payload-totp's 2-hour cookie. With the password it must not count as 2-step.
    await new Promise((r) => setTimeout(r, 1100)) // the cookie's time is in whole seconds
    expect((await theirs.login(u.email, body.password)).status).toBe(200)
    expect(theirs.jar.get('payload-totp')).toBe(oldCookie)
    expect(await theirs.strategy()).toBe('local-jwt')
    await theirs.send('POST', '/users/refresh-token') // nor be made fresh again
    expect(await theirs.strategy()).toBe('local-jwt')

    const fresh = new Browser()
    await fresh.login(u.email, body.password)
    expect((await fresh.send('POST', '/setup-totp', { secret: SECRET, token: code() })).body).toEqual({ ok: true })
    expect(await fresh.strategy()).toBe('totp')
    expect((await fresh.send('POST', '/users/refresh-token')).status).toBe(200)
    expect(await fresh.strategy()).toBe('totp') // a normal refresh keeps 2-step
    expect(await theirs.strategy()).toBeNull() // the old cookie is still worth nothing: this browser owes a code
  })

  it('a later login needs a new code even with the old cookie, also without a reset', async () => {
    const u = await newStaff(payload, 'sales')
    const b = new Browser()
    await b.enrol(u.email)
    await new Promise((r) => setTimeout(r, 1100))
    expect((await b.login(u.email)).status).toBe(200)
    expect(await b.strategy()).toBeNull() // signed in, but owes a code, so cannot even read their own row
    expect((await b.send('POST', '/verify-totp', { token: code() })).body).toEqual({ ok: true })
    expect(await b.strategy()).toBe('totp')
  })

  it('is for Admins who passed 2-step, and never for themselves', async () => {
    const u = await newStaff(payload, 'adviser')
    await guarded(`UPDATE users SET totp_secret = $2 WHERE id = $1`, [u.id, SECRET])
    for (const role of ['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const) {
      const b = new Browser()
      await b.enrol((await newStaff(payload, role)).email)
      expect((await reset(b, u.id)).status, role).toBe(403)
    }
    const notEnrolled = new Browser()
    await notEnrolled.login(admins[1].email)
    expect((await reset(notEnrolled, u.id)).status).toBe(403)
    await new Browser().enrol(admins[2].email)
    const noCode = new Browser()
    await noCode.login(admins[2].email)
    expect((await reset(noCode, u.id)).status).toBe(403)
    expect((await reset(new Browser(), u.id)).status).toBe(403)

    expect((await reset(boss, admins[0].id)).body.errors[0].message).toMatch(/another Admin/)
    expect((await reset(boss, admins[0].id.toUpperCase())).status).toBe(403)
    expect((await reset(boss, `${u.id}' OR '1'='1`)).status).toBe(400)
    expect((await reset(boss, crypto.randomUUID())).status).toBe(404)
    expect((await row(u.id)).totp_secret).toBe(SECRET)
    expect(await logged(u.id)).toEqual([])
  })

  it('refuses students and company people (no accounts collection yet, so the rule is called directly)', async () => {
    const endpoint = (payload.collections.users.config.endpoints || []).find((e) => e.path === '/:id/reset-2fa')!
    for (const kind of ['student', 'company']) {
      const req = await createLocalReq({}, payload)
      Object.assign(req, { user: { id: crypto.randomUUID(), collection: 'accounts', kind, role: 'admin' }, routeParams: { id: admins[1].id } })
      await expect(endpoint.handler(req), kind).rejects.toThrow()
    }
  })

  it('nothing is reset when the log cannot be written', async () => {
    const u = await newStaff(payload, 'adviser')
    await guarded(`UPDATE users SET totp_secret = $2 WHERE id = $1`, [u.id, SECRET])
    await q(`ALTER TABLE totp_reset_log RENAME TO totp_reset_log_gone`)
    try {
      expect((await reset(boss, u.id)).status).toBe(500)
    } finally {
      await q(`ALTER TABLE totp_reset_log_gone RENAME TO totp_reset_log`)
    }
    expect((await row(u.id)).totp_secret).toBe(SECRET)
  })
})

it('a failed query is logged without its values (a staff row holds the password hash and 2-step secret)', async () => {
  const logged: unknown[] = []
  const log = (first: unknown) =>
    (logger.options.hooks.logMethod as (args: unknown[], method: (...a: unknown[]) => void) => void).call({}, [first], (...a) => logged.push(...a))
  const secret = 'JBSWY3DPEHPK3PXP'
  const fail = () => payload.db.drizzle.execute(sql`SELECT ${secret}::uuid`).catch((e: unknown) => e)
  expect(inspect(await fail())).toContain(secret) // what Payload would log by itself
  log({ err: await fail() })
  log(await fail())
  log({ err: new Error('wrapped', { cause: await fail() }) })
  expect(logged).toHaveLength(3)
  for (const entry of logged) {
    expect(inspect(entry, { depth: 10 })).not.toContain(secret)
    expect(inspect(entry, { depth: 10 })).toContain('Failed query')
    expect(inspect(entry, { depth: 10 })).toContain('Postgres error 22P02') // the reason
  }
})

it('a database that does not answer, and an error of our own, are logged whole', async () => {
  const logged: unknown[] = []
  const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED', address: '127.0.0.1', port: 1 })
  const own = new Error('something of ours')
  for (const err of [refused, own]) (logger.options.hooks.logMethod as (args: unknown[], method: (...a: unknown[]) => void) => void).call({}, [{ err }], (...a) => logged.push(...a))
  expect(inspect(logged[0], { depth: 10 })).toContain('connect ECONNREFUSED 127.0.0.1:1')
  expect(inspect(logged[1], { depth: 10 })).toContain('something of ours')
})

describe('sign-in log', () => {
  const entries = (id: string) => q(`SELECT success, account_id FROM signin_log WHERE user_id = $1 ORDER BY id`, [id])

  it('records successes and failures, including refused right passwords', async () => {
    const u = await newStaff(payload, 'builder')
    await new Browser().login(u.email)
    await new Browser().login(u.email.toUpperCase(), 'wrong-password-9')
    await payload.login({ collection: 'users', data: { email: u.email, password: PASSWORD } }) // not only over REST
    await off(u.id)
    await new Browser().login(u.email)
    expect((await entries(u.id)).map((e) => e.success)).toEqual([true, false, true, false])
  })

  it('an unknown email leaves a row without anything personal', async () => {
    const [{ max }] = await q(`SELECT coalesce(max(id), 0) AS max FROM signin_log`)
    await new Browser().login(`nobody-${crypto.randomUUID()}@test.invalid`)
    await new Browser().send('POST', '/users/login', { email: { equals: 'x' }, password: ["' OR 1=1 --"] })
    const rows = await q(`SELECT * FROM signin_log WHERE id > $1`, [max])
    expect(rows).toHaveLength(2)
    for (const r of rows) expect(r).toEqual({ id: expect.any(String), user_id: null, account_id: null, at: expect.any(Date), success: false })
  })

  it('a log that cannot be written does not stop the login, and the error names no one', async () => {
    const u = await newStaff(payload, 'builder')
    const error = vi.spyOn(payload.logger, 'error').mockImplementation(() => {})
    await q(`ALTER TABLE signin_log RENAME TO signin_log_gone`)
    try {
      const b = new Browser()
      expect((await b.login(u.email)).status).toBe(200)
      expect(await b.strategy()).toBe('local-jwt') // the session was really saved
      expect(error.mock.calls.length).toBeGreaterThan(0)
      expect(JSON.stringify(error.mock.calls)).not.toContain(u.email)
    } finally {
      await q(`ALTER TABLE signin_log_gone RENAME TO signin_log`)
      error.mockRestore()
    }
  })
})
