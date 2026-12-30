import type { Payload } from 'payload'
import { createHash } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { newAccount, newEmail, PASSWORD, waiting } from './accounts.helpers'
import { realClock, setClock } from './clock.helpers'
import { atOnce } from './connections.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser, code, SECRET } from './http'
import { anyAddress, signIn, statuses, WRONG } from './signIn.helpers'
import { enrolled, enter, session, wrongCode, type Answer } from './totp.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// A 2-step code works once, and one visitor address gets only so many tries at codes.

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => q('DELETE FROM form_rate'))
afterEach(() => realClock(payload))

const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const HOUR = 3_600_000
const SETUP = { path: '/setup-totp', more: { secret: SECRET } } as const

const OK = { status: 200, body: { ok: true }, retryAfter: null }
const usedUp = (answer: Answer, label = 'a used code') => {
  expect(answer.body, label).toEqual({ ok: false, message: expect.stringMatching(/next code/i) })
  expect(answer.body.message, label).toMatch(/wait/i)
}
const wins = (answers: Answer[]) => answers.filter((a) => a.body.ok).length
const passed = async (browsers: Browser[]) => (await Promise.all(browsers.map((b) => b.strategy()))).filter((s) => s === 'totp').length

describe('C1 a code works once', () => {
  it('not twice in one session; the refusal leaves that session as it was, and the next code works at once', async () => {
    const { email } = await enrolled(payload)
    const [browser, used] = [await session(email), code()]
    expect(await enter(browser, used)).toEqual(OK)
    usedUp(await enter(browser, used))
    expect(await browser.strategy()).toBe('totp')
    expect(await enter(browser, code(1))).toEqual(OK)
    usedUp(await enter(browser, used), 'the first one, after the second was used')
  })

  it('not in another session either, which then has no pass; the next code works there at once', async () => {
    const { email } = await enrolled(payload)
    const [a, b, used] = [await session(email), await session(email), code()]
    expect(await enter(a, used)).toEqual(OK)
    usedUp(await enter(b, used))
    expect(await b.strategy()).toBeNull()
    expect(await enter(b, code(1))).toEqual(OK)
    expect([await a.strategy(), await b.strategy()]).toEqual(['totp', 'totp'])
  })

  it('the code of the setup does not work again at verify', async () => {
    const { email } = await newStaff(payload, 'editor')
    const [a, b, used] = [await session(email), await session(email), code()]
    expect(await enter(a, used, SETUP)).toEqual(OK)
    expect(await a.strategy()).toBe('totp')
    usedUp(await enter(b, used), 'in another session')
    usedUp(await enter(a, used), 'in the same session')
    expect(await b.strategy()).toBeNull()
    expect(await enter(b, code(1))).toEqual(OK)
  })

  it('two at the same moment, in two sessions: exactly one gets in', async () => {
    for (let round = 0; round < 6; round++) {
      const { email } = await enrolled(payload)
      const both = [await session(email), await session(email)]
      const used = code()
      const answers = await Promise.all(both.map((b) => enter(b, used)))
      expect(wins(answers), `round ${round + 1}`).toBe(1)
      usedUp(answers.find((a) => !a.body.ok)!)
      expect(await passed(both), `round ${round + 1}`).toBe(1)
    }
  })

  it('20 at the same moment: exactly one gets in, over sessions of their own and within one session', async () => {
    const { email } = await enrolled(payload)
    const all = await Promise.all(Array.from({ length: 20 }, () => session(email)))
    const used = code()
    expect(wins(await Promise.all(all.map((b) => enter(b, used))))).toBe(1)
    expect(await passed(all)).toBe(1)

    const other = await enrolled(payload)
    const [one, again] = [await session(other.email), code()]
    expect(wins(await Promise.all(Array.from({ length: 20 }, () => enter(one, again)))), 'one session').toBe(1)
  })

  it('two setups at the same moment with one code: at most one gets in', async () => {
    const { email } = await newStaff(payload, 'editor')
    const both = [await session(email), await session(email)]
    const used = code()
    const answers = await Promise.all(both.map((b) => enter(b, used, SETUP)))
    expect(wins(answers)).toBe(1)
    expect(await passed(both)).toBe(1)
  })

  // payload-totp takes the code of one half minute earlier and later, so a code can be used on both sides of the turn.
  it.each([
    ['the code of the last half minute', 0, 2],
    ['the code of the first half minute, used before it began', 1, 31],
  ])('not across the turn of an hour: %s', async (_, away, after) => {
    const turn = Math.ceil(Date.now() / HOUR) * HOUR + HOUR
    await setClock(payload, new Date(turn - 2_000))
    const { email } = await enrolled(payload)
    const [a, b, used] = [await session(email), await session(email), code(away)]
    expect(await enter(a, used)).toEqual(OK)
    await setClock(payload, new Date(turn + after * 1_000))
    expect(code(-1), 'payload-totp still takes it').toBe(used)
    usedUp(await enter(b, used))
    expect(await b.strategy()).toBeNull()
    expect(await enter(b, code(1))).toEqual(OK)
  })

  it('another person whose phone shows the same digits is not affected', async () => {
    const [p, other] = [await enrolled(payload), await enrolled(payload)]
    const used = code()
    expect(await enter(await session(p.email), used)).toEqual(OK)
    const theirs = await session(other.email)
    expect(await enter(theirs, used)).toEqual(OK)
    expect(await theirs.strategy()).toBe('totp')
  })

  it('a refused code is not a used one: after a wrong one the right one works', async () => {
    const { email } = await enrolled(payload)
    const browser = await session(email)
    const { body } = await enter(browser, wrongCode())
    expect(body).toEqual({ ok: false, message: expect.any(String) })
    expect(body.message, 'not the words of a used code').not.toMatch(/used/i)
    expect(await enter(browser, code())).toEqual(OK)
  })

  it('a used code spelt another way gets nobody in, and no value makes a server error', async () => {
    const { email } = await enrolled(payload)
    const used = code()
    expect(await enter(await session(email), used)).toEqual(OK)
    const wide = [...used].map((d) => String.fromCharCode(0xff10 + Number(d))).join('')
    for (const token of [` ${used}`, `${used} `, `${used}\n`, `0${used}`, wide, Number(used), [used], { toString: used }, null, '', "' OR 1=1 --", '9'.repeat(100_000)]) {
      const browser = await session(email)
      const { status, body } = await enter(browser, token)
      const label = String(JSON.stringify(token)).slice(0, 40)
      expect([status < 500, body.ok, await browser.strategy()], label).toEqual([true, false, null])
      await endLock(email)
    }
    usedUp(await enter(await session(email), used))
  })

  it('what is kept names no person and no code, and no plain hash of them', async () => {
    const { id, email } = await enrolled(payload)
    const browser = await session(email)
    const tables = (await q(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`)).map((t) => t.name as string)
    const rows = async () => {
      const all: { table: string; row: string }[] = []
      for (const table of tables) for (const { row } of await q(`SELECT t::text AS row FROM "${table}" t`)) all.push({ table, row })
      return all
    }
    const before = new Set((await rows()).map((r) => r.table + r.row))
    const [used, step] = [code(), String(Math.floor(Date.now() / 30_000))]
    expect(await enter(browser, used)).toEqual(OK)
    usedUp(await enter(browser, used)) // so something is kept
    const added = (await rows()).filter((r) => !before.has(r.table + r.row))

    const hashed = [used, step].flatMap((c) => [c, ...['', ':', ' ', '-', '|', '.', '/'].flatMap((s) => [id, email].flatMap((who) => [who + s + c, c + s + who]))])
    const plain = hashed.flatMap((text) => ['md5', 'sha1', 'sha256', 'sha512'].flatMap((how) => (['hex', 'base64', 'base64url'] as const).map((as) => createHash(how).update(text).digest(as))))
    const KNOWN = ['users', 'users_sessions', 'signin_log', 'totp_attempts'] // these name the person already, and rightly
    for (const { table, row } of added) {
      for (const secret of [used, step, ...plain]) expect(row.includes(secret), `${table} holds the code: ${row}`).toBe(false)
      if (!KNOWN.includes(table)) for (const who of [id, email]) expect(row.includes(who), `${table} names the person: ${row}`).toBe(false)
    }
  })

  it.each(['/verify-totp', '/setup-totp'] as const)('%s works with one database connection left', { timeout: 30_000 }, async (path) => {
    const people: Browser[] = []
    for (let i = 0; i < 14; i++) people.push(await session(path === '/verify-totp' ? (await enrolled(payload)).email : (await newStaff(payload, 'editor')).email))
    const calls = people.map((b) => async () => ({ status: (await enter(b, code(), path === '/setup-totp' ? SETUP : {})).body.ok ? 200 : 400 }))
    expect(await atOnce(payload, calls, 1)).toEqual({ outcome: 'finishes', answers: { 200: 14 }, visitor: 200 })
  })
})

// The person's own lock after 5 wrong codes, lifted, so that the limit of the address can be seen alone.
const endLock = async (email: string) => {
  await q(`UPDATE totp_attempts SET attempts = 0, lock_until = NULL WHERE id = (SELECT id::text FROM users WHERE email = $1)`, [email])
  await q('UPDATE users SET lock_until = NULL WHERE email = $1', [email])
}
const attempts = async (id: string) => (await q('SELECT attempts::int, lock_until FROM totp_attempts WHERE id = $1', [id]))[0]
const wrongFrom = async (browser: Browser, email: string, ip: string, n: number) => {
  for (let i = 0; i < n; i++) {
    if (i % 4 === 0) await endLock(email)
    const { status, body } = await enter(browser, wrongCode(), { ip })
    expect([status, body.ok], `wrong code ${i + 1}`).toEqual([200, false])
  }
  await endLock(email)
}
const tooMany = (answer: Answer, label = 'over the limit') => {
  expect(answer.status, label).toBe(429)
  expect(answer.body, label).toEqual({ ok: false, message: expect.stringMatching(/wait/i) })
  expect(answer.body.message, label).toMatch(/tr(y|ies)/i)
  expect(answer.retryAfter, label).toMatch(/^\d+$/)
  expect(Number(answer.retryAfter), label).toBeGreaterThan(0)
  expect(Number(answer.retryAfter), label).toBeLessThanOrEqual(3600)
}
const nobody = () => ({ slug: 'users' as const, email: newEmail() })

describe('C2 the limit of one visitor address', () => {
  it('10 wrong codes for one person, then 429: not compared, not counted for the person, and only from there', async () => {
    const [p, other, ip] = [await enrolled(payload), await enrolled(payload), anyAddress()]
    const browser = await session(p.email)
    await wrongFrom(browser, p.email, ip, 10)
    const before = await attempts(p.id)
    for (let i = 0; i < 8; i++) tooMany(await enter(browser, wrongCode(), { ip }), `wrong code ${i + 11}`)
    tooMany(await enter(browser, code(), { ip, headers: { 'x-forwarded-for': anyAddress(), 'x-real-ip': anyAddress() } }), 'the right code')
    tooMany(await enter(await session(p.email), code(), { ip }), 'another session of the same person')
    expect(await attempts(p.id), "the person's own count").toEqual(before)
    expect(await browser.strategy()).toBeNull()
    expect((await signIn({ slug: 'users', email: p.email })).status, 'the person can still sign in').toBe(200)

    expect((await enter(await session(other.email), wrongCode(), { ip })).status, 'another person from there').toBe(200)
    expect((await signIn(nobody(), WRONG, { ip })).status, 'a sign-in from there').toBe(401)
    expect(await enter(browser, code()), 'the same right code from another address: it was not used up').toEqual(OK)
  })

  it('30 at the same moment from one address: 10 are looked at', async () => {
    const [{ email }, ip] = [await enrolled(payload), anyAddress()]
    const browser = await session(email)
    const answers = await Promise.all(Array.from({ length: 30 }, () => enter(browser, wrongCode(), { ip })))
    expect(statuses(answers)).toEqual({ 200: 10, 429: 20 })
  })

  it('50 together with the wrong sign-ins of that address', async () => {
    const [p, other, ip] = [await enrolled(payload), await enrolled(payload), anyAddress()]
    const [browser, second] = [await session(p.email), await session(other.email)]
    const signIns = (n: number) => Promise.all(Array.from({ length: n }, () => signIn(nobody(), WRONG, { ip })))
    expect(statuses(await signIns(43))).toEqual({ 401: 43 })
    await wrongFrom(browser, p.email, ip, 6)
    expect((await enter(second, wrongCode(), { ip })).status, 'the 50th').toBe(200)
    tooMany(await enter(second, code(), { ip }), 'the 51st, a code')
    expect((await signIn(nobody(), WRONG, { ip })).status, 'the 51st, a sign-in').toBe(429)
    expect(await enter(second, code())).toEqual(OK)
  })

  it('ten wrong passwords for a person use up none of the ten codes', async () => {
    const [{ email }, ip] = [await enrolled(payload), anyAddress()]
    const browser = await session(email)
    expect(statuses(await Promise.all(Array.from({ length: 11 }, () => signIn({ slug: 'users', email }, WRONG, { ip }))))).toEqual({ 401: 10, 429: 1 })
    expect(await enter(browser, code(), { ip })).toEqual(OK)
  })

  it('a right code gives its try back, for the person and for the address', async () => {
    const [p, other, ip] = [await enrolled(payload), await enrolled(payload), anyAddress()]
    const browser = await session(p.email)
    await wrongFrom(browser, p.email, ip, 9)
    expect(await enter(browser, code(), { ip }), 'after 9 wrong ones').toEqual(OK)
    await wrongFrom(browser, p.email, ip, 1)
    tooMany(await enter(browser, code(1), { ip }), 'the 11th')

    const office = anyAddress()
    const wrongs = (n: number) => Promise.all(Array.from({ length: n }, () => signIn(nobody(), WRONG, { ip: office })))
    expect(statuses(await wrongs(49))).toEqual({ 401: 49 })
    expect(await enter(await session(other.email), code(), { ip: office }), 'after 49 wrong ones').toEqual(OK)
    expect(statuses(await wrongs(1)), 'the 50th').toEqual({ 401: 1 })
    expect(statuses(await wrongs(1)), 'the 51st').toEqual({ 429: 1 })
  })

  // Given back, the missing 429 would say that a code is right while the person is locked.
  it('a right code that is refused by the lock of the person counts like a wrong one', async () => {
    const [{ email }, ip] = [await enrolled(payload), anyAddress()]
    const browser = await session(email)
    for (let i = 0; i < 5; i++) await enter(browser, wrongCode())
    for (let i = 0; i < 10; i++) expect((await enter(browser, code(), { ip })).body.message).toMatch(/locked/i)
    tooMany(await enter(browser, code(), { ip }))
  })

  it('counts by clock hour: the next one starts new', async () => {
    const turn = Math.ceil(Date.now() / HOUR) * HOUR + HOUR
    await setClock(payload, new Date(turn - 2_000))
    const [{ email }, ip] = [await enrolled(payload), anyAddress()]
    const browser = await session(email)
    await wrongFrom(browser, email, ip, 10)
    tooMany(await enter(browser, wrongCode(), { ip }))
    await setClock(payload, new Date(turn + 1_000))
    expect(await enter(browser, code(), { ip })).toEqual(OK)
  })

  it('no login, or the login of a student: refused as before', async () => {
    const student = new Browser()
    const { email } = await newAccount(payload)
    expect((await student.send('POST', '/accounts/login', { email, password: PASSWORD })).status).toBe(200)
    for (const browser of [new Browser(), student]) {
      for (const options of [{}, SETUP]) {
        const { status, body } = await enter(browser, code(), options)
        expect([status, body]).toEqual([200, { ok: false, message: expect.any(String) }])
        expect([...browser.jar.keys()]).not.toContain('payload-totp')
      }
    }
  })
})

// payload-totp starts that count again whenever it takes a code, so a used one must not get that far.
it("C3 a used code does not start the person's own count again", async () => {
  const { email } = await enrolled(payload)
  const browser = await session(email)
  expect(await enter(browser, code())).toEqual(OK)
  for (let i = 0; i < 4; i++) expect((await enter(browser, wrongCode())).body.message).not.toMatch(/locked/i)
  usedUp(await enter(browser, code()))
  await enter(browser, wrongCode()) // the 5th
  expect(await enter(browser, code(1))).toMatchObject({ status: 200, body: { ok: false, message: expect.stringMatching(/locked/i) } })
})

it("C3 the person's own limit stays: 5 wrong codes from anywhere, then 10 minutes", async () => {
  const { id, email } = await enrolled(payload)
  const browser = await session(email)
  for (let i = 0; i < 5; i++) expect((await enter(browser, wrongCode())).body.message, `code ${i + 1}`).not.toMatch(/locked/i)
  for (const token of [wrongCode(), code()]) expect(await enter(browser, token)).toMatchObject({ status: 200, body: { ok: false, message: expect.stringMatching(/locked/i) } })
  const minutes = ((await attempts(id)).lock_until.getTime() - Date.now()) / 60_000
  expect(minutes).toBeGreaterThan(9)
  expect(minutes).toBeLessThanOrEqual(10)
  await endLock(email)
  expect(await enter(browser, code()), 'the right code, refused by the lock, was not used up').toEqual(OK)
})

// The words of a refusal (L4). Payload speaks the language of the browser when it has it; ours are the same for everybody.
describe('L4 what a refused code says', () => {
  const LANGUAGES: Record<string, string>[] = [{}, ...['de-DE,de;q=0.9', 'bn', 'ar'].map((l) => ({ 'accept-language': l }))]
  const explains = (message: string | undefined, label: string) => {
    expect(message, label).toMatch(/wait for the next code/i)
    expect(message, label).toMatch(/phone/i)
    expect(message, label).toMatch(/\btime\b|clock/i)
    expect(message, label).toMatch(/automatic|by itself/i)
    expect(message, label).toMatch(/ask an(other)? admin/i)
    expect(message, label).not.toMatch(/rescan/i)
  }

  it('a wrong one at the sign-in: the next code, the time of the phone, an Admin; nothing about scanning', async () => {
    const { email } = await enrolled(payload)
    const browser = await session(email)
    for (const headers of LANGUAGES) {
      const { status, body } = await enter(browser, wrongCode(), { headers })
      expect([status, body.ok]).toEqual([200, false])
      explains(body.message, JSON.stringify(headers))
      expect(body.message).not.toMatch(/scan|QR/i)
    }
  })

  it('a wrong one at the setup: the usual cause first, an old entry in the app, then the same facts; no lock', async () => {
    const browser = await session((await newStaff(payload, 'editor')).email)
    for (const headers of LANGUAGES) {
      const { status, body } = await enter(browser, wrongCode(), { ...SETUP, headers })
      expect([status, body.ok]).toEqual([200, false])
      explains(body.message, JSON.stringify(headers))
      expect(body.message).toMatch(/old IEC entry.*delete it.*scan the code on this page.*type the new code/i)
    }
    for (let i = 0; i < 6; i++) await enter(browser, wrongCode(), SETUP)
    expect(await enter(browser, code(), SETUP)).toEqual(OK)
  })

  it('the lock after 5 wrong ones: 10 minutes, the button of another Admin, and that the password is refused too', async () => {
    const { email } = await enrolled(payload)
    const browser = await session(email)
    for (let i = 0; i < 5; i++) await enter(browser, wrongCode())
    for (const headers of LANGUAGES) {
      for (const token of [wrongCode(), code()]) {
        const { status, body } = await enter(browser, token, { headers })
        expect([status, body.ok]).toEqual([200, false])
        expect(body.message).toMatch(/locked/i)
        expect(body.message).toMatch(/10 minutes/i)
        expect(body.message).toMatch(/another admin/i)
        expect(body.message).toContain('Force Unlock')
        expect(body.message).toMatch(/password/i)
      }
    }
  })

  it.each(['users', 'accounts'] as const)('the login of %s says nothing of a lock: word for word what it says to a wrong password', async (slug) => {
    const { id, email } = slug === 'users' ? await enrolled(payload) : await newAccount(payload)
    const before = await signIn({ slug, email }, WRONG)
    if (slug === 'users') {
      const browser = await session(email)
      for (let i = 0; i < 6; i++) await enter(browser, wrongCode())
    } else await q(`UPDATE accounts SET login_attempts = 20, lock_until = now() + interval '10 minutes' WHERE id = $1`, [id])
    const locked = await signIn({ slug, email })
    expect([locked.status, locked.json]).toEqual([401, before.json])
    expect(locked.json).toEqual({ errors: [{ message: 'The email or password provided is incorrect.' }] })
  })
})
