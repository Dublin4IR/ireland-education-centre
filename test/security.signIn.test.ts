import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { fakeMail, newAccount, newEmail, PASSWORD, settle, tokenIn, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { atOnce } from './connections.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser, code } from './http'
import { anyAddress, compared, hashes, OWN, person, post, signIn, SLUGS, statuses, watchHash, wrong, WRONG, type Person, type Slug } from './signIn.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

// Guessing passwords and 2-step codes, and sign-in requests sent by another site. "At once" is really at once: the requests
// are all started before the first one is answered. Unless a test says otherwise each comes from an address of its own.

let payload: Payload
let mail: ReturnType<typeof fakeMail>
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(async () => {
  watchHash(undefined)
  mail.length = waiting.length = hashes.length = 0
  await q('DELETE FROM form_rate')
})

const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const endLock = (p: Person) => q(`UPDATE ${p.slug} SET lock_until = now() - interval '1 second' WHERE id = $1`, [p.id])
const lock = async (p: Person) => (await q(`SELECT lock_until AS until, extract(epoch FROM lock_until - now()) / 60 AS minutes FROM ${p.slug} WHERE id = $1`, [p.id]))[0] as { until: Date | null; minutes: string | null }
const logRows = async () => (await q('SELECT count(*)::int AS n FROM signin_log'))[0].n as number
// Every count of this hour becomes one of the hour before. Older ones go first, or the two could meet on one key.
const nextHour = async () => {
  await q(`DELETE FROM form_rate WHERE hour < date_trunc('hour', now())`)
  await q(`UPDATE form_rate SET hour = hour - interval '1 hour'`)
}
const resetToken = (p: Person) => payload.forgotPassword({ collection: p.slug, data: { email: p.email }, disableEmail: true }) as Promise<string>

describe.each(SLUGS)('A1 %s: 20 wrong passwords, then 10 minutes', (slug) => {
  it('19 at once do not lock, a right one starts the count again, the 20th locks for 10 minutes', async () => {
    const p = await person(payload, slug)
    for (let round = 0; round < 2; round++) {
      expect(statuses(await wrong(p, 19))).toEqual({ 401: 19 })
      expect((await signIn(p)).status, `the right password after 19 wrong ones, round ${round + 1}`).toBe(200)
    }
    await wrong(p, 19)
    expect((await signIn({ slug, email: ` ${p.email.toUpperCase()} ` }, WRONG)).status).toBe(401) // the same person, spelt another way
    const { until, minutes } = await lock(p)
    expect(Number(minutes)).toBeGreaterThan(9)
    expect(Number(minutes)).toBeLessThanOrEqual(10)

    hashes.length = 0
    expect((await signIn(p)).status, 'the right password while locked').toBe(401)
    await wrong(p, 5)
    expect(compared(p), 'wrong passwords compared while locked').toBe(0)
    expect((await lock(p)).until, 'tries while locked do not make the lock longer').toEqual(until)

    await endLock(p)
    expect((await signIn(p)).status, 'the right password after the lock').toBe(200)
    await wrong(p, 19)
    expect((await signIn(p)).status, 'an ended lock leaves no old tries').toBe(200)
  })

  it('ten right passwords at once all get in, also beside nine wrong ones', async () => {
    const p = await person(payload, slug)
    const [right] = await Promise.all([Promise.all(Array.from({ length: 10 }, () => signIn(p))), wrong(p, 9)])
    expect(statuses(right)).toEqual({ 200: 10 })
    expect((await signIn(p)).status).toBe(200)
  })

  // The right password is sent at the same moment, after this many wrong ones; or just when the 20th is being compared.
  it.each([40, 100, 'the 20th'] as const)('100 at once, new and after an old lock: at most 20 compared, and the right one after %s is refused', async (place) => {
    const p = await person(payload, slug)
    for (const when of ['a fresh count', 'just after an old lock ended']) {
      hashes.length = 0
      let right: ReturnType<typeof signIn> | undefined
      const sendRight = () => (right ??= signIn(p))
      if (place === 'the 20th') watchHash(() => void (compared(p) === 20 && sendRight()))
      const all = Array.from({ length: 100 }, (_, i) => {
        if (i === place) void sendRight()
        return signIn(p, WRONG)
      })
      expect(statuses(await Promise.all(all)), when).toEqual({ 401: 100 })
      const { status, cookies } = await sendRight()
      watchHash(undefined)
      expect(compared(p), `wrong passwords compared, ${when}`).toBeLessThanOrEqual(20)
      expect([status, cookies], `the right password, ${when}`).toEqual([401, []])
      expect(await q(`SELECT 1 FROM ${slug}_sessions WHERE _parent_id = $1`, [p.id])).toEqual([])
      expect(Number((await lock(p)).minutes), `locked, ${when}`).toBeGreaterThan(9)
      // Otherwise the time taken says which tries were not compared, so that this address has an account.
      if (slug === 'accounts') expect(hashes.length, `one hash for each request, ${when}`).toBe(101)
      await endLock(p)
    }
  })

  it('a new password by link lifts the lock and the count', async () => {
    const p = await person(payload, slug)
    await wrong(p, 20)
    expect((await signIn(p)).status).toBe(401)
    expect((await post(`/${slug}/reset-password`, { token: await resetToken(p), password: PASSWORD })).status).toBe(200)
    expect((await signIn(p)).status).toBe(200)
    await wrong(p, 15)
    expect((await post(`/${slug}/reset-password`, { token: await resetToken(p), password: PASSWORD })).status).toBe(200)
    await wrong(p, 15)
    expect((await signIn(p)).status).toBe(200)
  })

  it('works with one database connection left', { timeout: 30_000 }, async () => {
    const [p, other] = [await person(payload, slug), await person(payload, slug)]
    const calls = [...Array.from({ length: 6 }, () => () => signIn(p, WRONG)), ...Array.from({ length: 6 }, () => () => signIn(other))]
    expect(await atOnce(payload, calls, 1)).toEqual({ outcome: 'finishes', answers: { 200: 6, 401: 6 }, visitor: 200 })
  })
})

describe('A1 what else touches the count', () => {
  it("an Admin's unlock lifts the lock and the count of a colleague", async () => {
    const boss = await staffBrowser(payload, 'admin')
    const p = await person(payload, 'users')
    const unlock = async () => expect((await boss.send('POST', '/users/unlock', { email: p.email })).status).toBe(200)
    await wrong(p, 20)
    expect((await signIn(p)).status).toBe(401)
    await unlock()
    expect((await signIn(p)).status).toBe(200)
    await wrong(p, 15)
    await unlock()
    await wrong(p, 15)
    expect((await signIn(p)).status).toBe(200)
  })

  it('/confirm: 20 wrong passwords lock it, a right one confirms and clears the count', async () => {
    const make = async () => {
      const email = newEmail()
      const { status } = await post('/accounts/sign-up', { name: 'Test Student', email, dateOfBirth: '2000-01-31', password: PASSWORD, privacyNotice: true })
      expect(status).toBe(200)
      await settle()
      const token = tokenIn(mail.find((m) => m.to === email))
      return { slug: 'accounts' as const, email, confirm: (password = PASSWORD) => post('/accounts/confirm', { token, password }) }
    }
    const a = await make()
    expect(statuses(await Promise.all(Array.from({ length: 19 }, () => a.confirm(WRONG))))).toEqual({ 400: 19 })
    expect((await a.confirm()).status).toBe(200)
    await wrong(a, 19)
    expect((await signIn(a)).status).toBe(200)

    const b = await make()
    for (const { json } of await Promise.all(Array.from({ length: 20 }, () => b.confirm(WRONG)))) {
      expect(json.errors[0].data.errors[0]).toEqual({ path: 'password', message: expect.stringMatching(/After 20 wrong tries, wait 10 minutes/) })
    }
    expect((await b.confirm()).status, 'the right password while locked').toBe(400)
    await q('UPDATE accounts SET lock_until = now() - interval \'1 second\' WHERE email = $1', [b.email])
    expect((await b.confirm()).status).toBe(200)
  })

  it('a right password never counts as a wrong one: asked for again when signed in, or before the address is confirmed', async () => {
    const p = await person(payload, 'accounts')
    const browser = new Browser()
    await browser.send('POST', '/accounts/login', { email: p.email, password: PASSWORD })
    await wrong(p, 16) // and 5 right ones: more than 20 together. 5 changes an hour is the limit
    for (let i = 0; i < 5; i++) expect((await post('/accounts/change-email', { email: newEmail(), currentPassword: PASSWORD }, { browser })).status).toBe(200)
    expect((await signIn(p)).status).toBe(200)

    const { email } = await newAccount(payload, { _verified: false })
    const early = { slug: 'accounts' as const, email }
    await wrong(early, 13)
    for (let i = 0; i < 8; i++) expect((await signIn(early)).status).toBe(401)
    await q('UPDATE accounts SET _verified = true WHERE email = $1', [email])
    expect((await signIn(early)).status).toBe(200)
  })
})

describe('A2 the 2-step code keeps its own 5', () => {
  // A wrong code that is not the right one of a neighbouring half minute either.
  const wrongCode = () => String((Number(code()) + 500_000) % 1_000_000).padStart(6, '0')
  // Each from an address of its own: the limit of one address is tested in security.totpCodes.
  const send = async (b: Browser, token: string) => {
    const res = await b.fetch('POST', '/verify-totp', JSON.stringify({ token }), { 'x-vercel-forwarded-for': anyAddress() })
    return { status: res.status, body: await res.json() }
  }
  const refused = ({ body }: { body: { message?: string } }) => /locked/i.test(body.message ?? '')
  const enrolled = async () => {
    const p = await person(payload, 'users')
    await new Browser().enrol(p.email)
    const browser = new Browser()
    expect((await browser.login(p.email)).status).toBe(200)
    return { p, browser }
  }

  it('one after another: the 6th is refused, right or wrong, and so is the password until the lock ends', async () => {
    const { p, browser } = await enrolled()
    for (let i = 0; i < 5; i++) expect(refused(await send(browser, wrongCode())), `code ${i + 1}`).toBe(false)
    expect(refused(await send(browser, wrongCode()))).toBe(true)
    expect(refused(await send(browser, code()))).toBe(true)
    expect(await browser.strategy()).toBeNull()
    expect((await signIn(p)).status, 'the password while the codes are locked').toBe(401)
    expect(Number((await lock(p)).minutes)).toBeGreaterThan(9)

    await endLock(p)
    await q(`UPDATE totp_attempts SET lock_until = now() - interval '1 second' WHERE id = $1`, [p.id])
    expect((await signIn(p)).status).toBe(200)
    expect((await send(browser, code())).body).toEqual({ ok: true })
    expect(await browser.strategy()).toBe('totp')
  })

  it('40 at once: at most 5 are checked, and the right one after them is refused', async () => {
    const { p, browser } = await enrolled()
    const answers = await Promise.all(Array.from({ length: 40 }, () => send(browser, wrongCode())))
    expect(answers.filter((a) => !refused(a)).length).toBeLessThanOrEqual(5)
    // Not sent with the 40: of requests sent together any can be counted first, and then the right code rightly gets in.
    expect(refused(await send(browser, code()))).toBe(true)
    expect(await browser.strategy()).toBeNull()
    expect((await signIn(p)).status).toBe(401)
  })

  // Here the right code is one of the crowd: it has seen no lock, and is held back until 5 others are counted.
  it.each(['before', 'after'] as const)('a right code among 40 wrong ones, counted just %s the lock, is refused', async (when) => {
    const { browser } = await enrolled()
    const real = payload.db.updateOne
    const [waiting, five, counted] = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    let first = true
    const spy = vi.spyOn(payload.db, 'updateOne').mockImplementation(async (write) => {
      if (write.collection !== 'totp-attempts') return real.call(payload.db, write)
      if (first) {
        first = false
        waiting.resolve()
        await five.promise
        return real.call(payload.db, write).finally(counted.resolve)
      }
      if (when === 'before' && write.data.lockUntil) await counted.promise
      const row = await real.call(payload.db, write)
      if (when === 'before' ? row?.attempts === 5 : write.data.lockUntil) five.resolve()
      return row
    })
    onTestFinished(() => spy.mockRestore())
    const right = send(browser, code())
    await waiting.promise
    await Promise.all(Array.from({ length: 40 }, () => send(browser, wrongCode())))
    five.resolve() // never counted to 5, or never locked: fail below, not wait for ever
    expect(refused(await right)).toBe(true)
    expect(await browser.strategy()).toBeNull()
  })

  it('a right password does not give new codes, and wrong passwords use none up', async () => {
    const { p, browser } = await enrolled()
    await wrong(p, 12)
    for (let i = 0; i < 4; i++) expect(refused(await send(browser, wrongCode())), `code ${i + 1}`).toBe(false)
    expect((await signIn(p)).status).toBe(200)
    expect(refused(await send(browser, wrongCode()))).toBe(false)
    expect(refused(await send(browser, code()))).toBe(true)
  })
})

describe.each(SLUGS)('A3 %s: the limits of one visitor address', (slug) => {
  const TOO_MANY = { status: 429, json: { errors: [{ message: 'Too many tries. Please wait an hour and try again.' }] }, cookies: [], retryAfter: '3600' }
  const nobody = () => ({ slug, email: newEmail() })

  it('10 wrong on one account, then 429 with no hash and no log row; the same for an unknown email', async () => {
    const p = await person(payload, slug)
    const answers = []
    for (const who of [p, nobody()]) {
      const ip = anyAddress()
      const before = await logRows()
      const seen = await wrong(who, 8, { ip })
      seen.push(await signIn({ slug, email: who.email.toUpperCase() }, WRONG, { ip }), await signIn({ slug, email: ` ${who.email}` }, WRONG, { ip }))
      expect(statuses(seen)).toEqual({ 401: 10 })
      expect(await logRows()).toBe(before + 10)
      hashes.length = 0
      const over = [await signIn(who, WRONG, { ip, headers: { 'x-forwarded-for': anyAddress(), 'x-real-ip': anyAddress() } }), await signIn(who, PASSWORD, { ip })]
      for (const res of over) expect(res).toMatchObject(TOO_MANY)
      expect(hashes, 'no hash once refused').toEqual([])
      expect(await logRows(), 'no log row once refused').toBe(before + 10)
      answers.push([...seen, ...over].map(({ status, text, retryAfter }) => ({ status, text, retryAfter })))
      expect((await signIn(nobody(), WRONG, { ip })).status, 'another email from there').toBe(401)
      await nextHour()
      expect((await signIn(who, WRONG, { ip })).status, 'the next hour').toBe(401)
    }
    expect(answers[1]).toEqual(answers[0])
    expect((await signIn(p)).status, 'the owner, from another address').toBe(200)
    for (const { key_hash: key } of await q('SELECT key_hash FROM form_rate')) expect(key).toMatch(/^[0-9a-f]{64}$/) // no address, no email
  })

  it('30 at once from one address: 10 are compared', async () => {
    const p = await person(payload, slug)
    expect(statuses(await wrong(p, 30, { ip: anyAddress() }))).toEqual({ 401: 10, 429: 20 })
    expect(compared(p)).toBe(10)
  })

  it('50 wrong in all, also at once and over many emails, then 429 until the next hour', async () => {
    const [p, ip, other] = [await person(payload, slug), anyAddress(), anyAddress()]
    const seen = await Promise.all(Array.from({ length: 49 }, () => signIn(nobody(), WRONG, { ip })))
    expect(statuses(seen)).toEqual({ 401: 49 })
    expect((await signIn(p, WRONG, { ip })).status, 'the 50th').toBe(401)
    const before = await logRows()
    hashes.length = 0
    expect(await signIn(p, WRONG, { ip }), 'the 51st').toMatchObject(TOO_MANY)
    expect(await signIn(nobody(), WRONG, { ip })).toMatchObject(TOO_MANY)
    expect([hashes.length, await logRows()]).toEqual([0, before])
    expect((await signIn(p, PASSWORD, { ip: other })).status).toBe(200)
    await nextHour()
    expect((await signIn(p, PASSWORD, { ip })).status, 'the next hour').toBe(200)

    expect(statuses(await Promise.all(Array.from({ length: 70 }, () => signIn(nobody(), WRONG, { ip: other }))))).toEqual({ 401: 50, 429: 20 })
  })

  it('one IPv6 customer is one visitor, whatever the end of the address', async () => {
    const p = await person(payload, slug)
    const from = (end: string) => signIn(p, WRONG, { ip: `2001:db8:aa:${end}` })
    for (let i = 1; i <= 10; i++) expect((await from(`1::${i.toString(16)}`)).status).toBe(401)
    expect((await from('1:ffff:1:2:3')).status).toBe(429)
    expect((await from('2::1')).status, 'the customer next door').toBe(401)
  })

  it('60 right sign-ins behind one address use nothing up, and earn nothing', async () => {
    const [ip, office] = [anyAddress(), await Promise.all(Array.from({ length: 5 }, () => person(payload, slug)))]
    for (let i = 0; i < 12; i++) expect(statuses(await Promise.all(office.map((p) => signIn(p, PASSWORD, { ip }))))).toEqual({ 200: 5 })
    // Somebody with a login of their own does not get more guesses by using it in between.
    for (let i = 0; i < 5; i++) {
      expect(statuses(await Promise.all(Array.from({ length: 10 }, () => signIn(nobody(), WRONG, { ip }))))).toEqual({ 401: 10 })
      if (i < 4) expect((await signIn(office[0], PASSWORD, { ip })).status).toBe(200)
    }
    expect((await signIn(nobody(), WRONG, { ip })).status, 'the 51st wrong one').toBe(429)
  })

  // Given back, the missing 429 would say that the password is right, or that the address has an account of that kind.
  it.each(slug === 'accounts' ? ['locked', 'not confirmed'] : ['locked', 'deactivated'])('a right password that is refused (%s) counts like a wrong one', async (why) => {
    const p = await person(payload, slug)
    if (why === 'locked') await wrong(p, 20)
    if (why === 'not confirmed') await q('UPDATE accounts SET _verified = false WHERE id = $1', [p.id])
    if (why === 'deactivated') await payload.update({ collection: 'users', id: p.id, data: { deactivatedAt: new Date().toISOString() } })
    const ip = anyAddress()
    const seen = []
    for (let i = 0; i < 11; i++) seen.push((await signIn(p, PASSWORD, { ip })).status)
    expect(seen).toEqual([...Array(10).fill(401), 429])
  })
})

describe('A4 the password asked for again', () => {
  it('counts towards the lock, never towards the limit of the address', async () => {
    const p = await person(payload, 'accounts')
    const [ip, browser] = [anyAddress(), new Browser()]
    expect((await browser.send('POST', '/accounts/login', { email: p.email, password: PASSWORD })).status).toBe(200)
    const change = (currentPassword: string) => post('/accounts/change-password', { currentPassword, newPassword: PASSWORD }, { ip, browser })
    for (let i = 0; i < 12; i++) expect((await change(WRONG)).status, `check ${i + 1}`).toBe(400)
    expect((await signIn(p, WRONG, { ip })).status, 'a sign-in from the same address').toBe(401)
    await wrong(p, 6)
    expect((await change(PASSWORD)).status, 'after 19').toBe(200)
    const { salt } = (await q('SELECT salt FROM accounts WHERE id = $1', [p.id]))[0]
    hashes.length = 0
    // 401 is allowed from here on: Payload's lock-out may end sessions that are younger than 20 seconds.
    for (const { status } of await Promise.all(Array.from({ length: 60 }, () => change(WRONG)))) expect([400, 401]).toContain(status)
    expect(compared({ salt }), 'compared, 60 at once').toBeLessThanOrEqual(20)
    expect([400, 401], 'while locked').toContain((await change(PASSWORD)).status)
    expect((await signIn(p)).status, 'while locked').toBe(401)
  })

  it('still works from an address that may not sign in any more', async () => {
    const p = await person(payload, 'accounts')
    const [ip, browser] = [anyAddress(), new Browser()]
    await browser.send('POST', '/accounts/login', { email: p.email, password: PASSWORD })
    await Promise.all(Array.from({ length: 51 }, () => signIn({ slug: 'accounts', email: newEmail() }, WRONG, { ip })))
    expect((await signIn(p, PASSWORD, { ip })).status).toBe(429)
    expect((await post('/accounts/change-password', { currentPassword: PASSWORD, newPassword: PASSWORD }, { ip, browser })).status).toBe(200)
  })
})

it('A5 accounts: unknown, wrong, locked and not confirmed get one answer, after one full hash each', async () => {
  const [known, locked, early] = [await person(payload, 'accounts'), await person(payload, 'accounts'), await person(payload, 'accounts')]
  await wrong(locked, 20)
  await q('UPDATE accounts SET _verified = false WHERE id = $1', [early.id])
  const cases = { unknown: [newEmail(), PASSWORD], wrong: [known.email, WRONG], locked: [locked.email, PASSWORD], 'not confirmed': [early.email, PASSWORD] }
  for (const [what, [email, password]] of Object.entries(cases)) {
    hashes.length = 0
    const { status, json, cookies, retryAfter } = await signIn({ slug: 'accounts', email }, password)
    expect({ status, json, cookies, retryAfter }, what).toEqual({ status: 401, json: { errors: [{ message: 'The email or password provided is incorrect.' }] }, cookies: [], retryAfter: null })
    expect(hashes.map((h) => h.rounds), what).toEqual([600_000])
  }
})

describe.each(SLUGS)('A6 %s: login and reset-password asked for by another site', (slug) => {
  const form = (data: object) => {
    const f = new FormData()
    f.set('_payload', JSON.stringify(data))
    return f
  }
  // Everything a sign-in or a reset may change or count.
  const state = async (p: Person) =>
    JSON.stringify([await q(`SELECT * FROM ${slug} WHERE id = $1`, [p.id]), await q(`SELECT * FROM ${slug}_sessions WHERE _parent_id = $1`, [p.id]), await logRows(), await q('SELECT * FROM form_rate ORDER BY key_hash'), hashes.length])
  const both = async () => {
    const p = await person(payload, slug)
    const token = await resetToken(p)
    const requests: [string, object][] = [[`/${slug}/login`, { email: p.email, password: PASSWORD }], [`/${slug}/reset-password`, { token, password: PASSWORD }]]
    return { p, requests }
  }
  const nothingHappens = async (p: Person, label: string, allowed: number[], send: () => ReturnType<typeof post>) => {
    const before = await state(p)
    const { status, cookies } = await send()
    expect(allowed, `${label}: ${status}`).toContain(status)
    expect(cookies, label).toEqual([])
    expect(await state(p), label).toBe(before)
  }

  it('a foreign Origin is refused before anything is counted; our own and none at all are allowed', async () => {
    const { p, requests } = await both()
    const FOREIGN = ['https://evil.test.invalid', 'null', `${OWN}.evil.test.invalid`, `${OWN}@evil.test.invalid`, 'https://localhost:3000', 'http://localhost:3001', 'http://localhost', 'http://sub.localhost:3000', 'http://127.0.0.1:3000']
    for (const [path, body] of requests) {
      for (const origin of FOREIGN) await nothingHappens(p, `${path} from ${origin}`, [403], () => post(path, body, { headers: { origin } }))
      const foreign = { headers: { origin: FOREIGN[0] } }
      await nothingHappens(p, `${path} by form`, [403, 415], () => post(path, form(body), foreign))
      await nothingHappens(p, `${path} with a slash at the end`, [403, 404], () => post(`${path}/`, body, foreign))
      // A wrong password from there must not lock the person out either.
      await nothingHappens(p, `${path} with wrong values`, [403], () => post(path, { ...body, password: WRONG, token: 'x' }, foreign))
    }
    for (const headers of [{ origin: null }, { origin: OWN }]) expect((await post(requests[0][0], requests[0][1], { headers })).cookies).toHaveLength(1)
    expect((await post(requests[1][0], requests[1][1], { headers: { origin: null } })).status, 'the link was not used up').toBe(200)
  })

  if (slug === 'users') {
    it('the screens of /admin still work: a form with the fields in _payload, from our own address', async () => {
      const { requests } = await both()
      for (const [path, body] of requests) {
        const { status, cookies } = await post(path, form(body))
        expect([path, status, cookies.length]).toEqual([path, 200, 1])
      }
    })
    return
  }

  it('only application/json is taken', async () => {
    const { p, requests } = await both()
    for (const [path, body] of requests) {
      const json = JSON.stringify(body)
      const typed = (type: string | null, text = json) => () => post(path, new TextEncoder().encode(text), { headers: { 'content-type': type } })
      const REFUSED: Record<string, () => ReturnType<typeof post>> = {
        'a form with _payload': () => post(path, form(body)),
        'a plain form': () => post(path, new URLSearchParams(body as Record<string, string>)),
        'a plain form with _payload': () => post(path, new URLSearchParams({ _payload: json })),
        'text/plain': typed('text/plain'),
        'no type': typed(null),
        'a type that starts the same': typed('application/jsonp'),
        'json only as a parameter': typed('text/plain; application/json'),
        'json as a second type': typed('text/plain, application/json'),
      }
      for (const [label, send] of Object.entries(REFUSED)) {
        await nothingHappens(p, `${path}: ${label}`, [415], send)
      }
    }
    // Capitals mean the same (RFC 9110, 8.3.1). Taken or refused are both fine, a sign-in half done is not.
    const capitals = await post(requests[0][0], requests[0][1], { headers: { 'content-type': 'APPLICATION/JSON' } })
    expect([200, 400, 415]).toContain(capitals.status)
    expect(capitals.cookies).toHaveLength(capitals.status === 200 ? 1 : 0)
    for (const [path, body] of requests) expect((await post(path, body, { headers: { 'content-type': 'application/json; charset=utf-8' } })).status, `${path} with a charset`).toBe(200)
  })
})

it('hostile sign-in values get a plain refusal, never a server error or a cookie', async () => {
  const [{ email }, staff] = [await newAccount(payload), await newStaff(payload, 'editor')]
  const long = 'x'.repeat(1_000_000)
  for (const [slug, address] of [['accounts', email], ['users', staff.email]] as [Slug, string][]) {
    for (const [e, p] of [[address, undefined], [address, null], [address, 12], [address, { a: 1 }], [address, [PASSWORD]], [address, long], [{ like: '%' }, PASSWORD], [['a@test.invalid'], PASSWORD], [null, PASSWORD], [`' OR 1=1 --`, PASSWORD], [`${long}@test.invalid`, PASSWORD]]) {
      const { status, cookies } = await post(`/${slug}/login`, { email: e, password: p })
      const label = `${slug} ${String(JSON.stringify([e, p])).slice(0, 80)}`
      expect([400, 401], label).toContain(status)
      expect(cookies, label).toEqual([])
    }
  }
})
