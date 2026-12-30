import type { Payload } from 'payload'
import { createHmac } from 'node:crypto'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { newStaff, payloadInstance } from './helpers'
import { Browser, code } from './http'
import { enrolled, enter, session } from './totp.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// The 2-step pass (payload-totp's cookie) belongs to the one session in which the code was entered.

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
afterEach(() => void vi.useRealTimers())

const PASS = 'payload-totp'
const pass = (b: Browser) => b.jar.get(PASS)!
const withPass = (b: Browser, value: string) => {
  const copy = new Browser()
  copy.jar = new Map([...b.jar, [PASS, value]])
  return copy
}
const refresh = (b: Browser) => b.send('POST', '/users/refresh-token')
const read = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as Record<string, unknown>
const sign = (claims: object, secret = payload.secret) => {
  const body = [{ alg: 'HS256', typ: 'JWT' }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.')
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`
}
const nextSecond = () => new Promise((done) => setTimeout(done, 1_100)) // the times in both cookies are whole seconds
// No pass: 2-step is owed, so not even their own row can be read, and a refresh does not change that.
const owesACode = async (b: Browser, label = 'the pass') => {
  expect(await b.strategy(), label).toBeNull()
  expect((await b.send('GET', '/users')).status, label).toBe(403)
  await refresh(b)
  expect(await b.strategy(), `${label}, after a refresh`).toBeNull()
}
const enterCode = async (b: Browser, away = 0) => {
  expect((await enter(b, code(away))).body).toEqual({ ok: true })
  expect(await b.strategy()).toBe('totp')
}

describe('C4 the pass of session A in session B of the same person', () => {
  it.each([
    ['earlier', 'before a refresh of A'],
    ['earlier', 'after a refresh of A'],
    ['later', 'before a refresh of A'],
    ['later', 'after a refresh of A'],
  ])('B made %s, %s: it does not count', async (order, when) => {
    const { email } = await enrolled(payload)
    const early = order === 'earlier' ? await session(email) : null
    if (early) await nextSecond()
    const a = await session(email)
    await enterCode(a)
    if (!early) await nextSecond()
    const b = early ?? (await session(email))
    if (when.startsWith('after')) {
      await nextSecond()
      expect((await refresh(a)).status).toBe(200)
    }
    await owesACode(withPass(b, pass(a)))
    expect(await a.strategy(), 'A keeps its own').toBe('totp')

    // B gets a pass by a code of its own, and that one is worth nothing in A.
    await enterCode(b, 1)
    await owesACode(withPass(a, pass(b)), 'the pass of B in A')
    expect([await a.strategy(), await b.strategy()]).toEqual(['totp', 'totp'])
  })

  it('made in the same second: it does not count, also in the browser that signs in again', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Math.floor(Date.now() / 30_000) * 30_000 + 5_000 })
    const { email } = await enrolled(payload)
    const [a, b] = [await session(email), await session(email)]
    await enterCode(a)
    await owesACode(withPass(b, pass(a)))
    expect((await a.login(email)).status).toBe(200)
    expect(a.jar.has(PASS)).toBe(true)
    await owesACode(a, 'the old pass after a new sign-in')
  })

  it('ends with its session: after A signed out it opens nothing', async () => {
    const { email } = await enrolled(payload)
    const [b, a] = [await session(email), await session(email)]
    await enterCode(a)
    const copy = withPass(a, pass(a))
    expect(await copy.strategy()).toBe('totp')
    expect((await a.send('POST', '/users/logout')).status).toBe(200)
    expect(await copy.strategy(), 'both cookies of A, kept').toBeNull()
    expect((await copy.send('GET', '/users')).status).toBe(403)
    await owesACode(withPass(b, pass(copy)), 'in B')
    await owesACode(withPass(await session(email), pass(copy)), 'in a session made after it')
  })
})

describe('C4 a refresh', () => {
  it('keeps the pass of the same session, more than once', async () => {
    const { email } = await enrolled(payload)
    const a = await session(email)
    await enterCode(a)
    for (let i = 0; i < 3; i++) {
      expect((await refresh(a)).status).toBe(200)
      expect(await a.strategy(), `refresh ${i + 1}`).toBe('totp')
    }
    await nextSecond()
    const old = pass(a)
    await refresh(a)
    expect(Number(read(pass(a)).exp), 'and makes it last longer').toBeGreaterThan(Number(read(old).exp))
  })

  it('gives a session without a pass none', async () => {
    const { email } = await enrolled(payload)
    const b = await session(email)
    expect((await refresh(b)).status).toBe(200)
    expect(b.jar.has(PASS)).toBe(false)
    await owesACode(b, 'no pass')
  })

  it('and signing out over GraphQL follow the same rules', async () => {
    const { email } = await enrolled(payload)
    const [b, a] = [await session(email), await session(email)]
    const refreshed = async (who: Browser) => expect((await who.graphql('mutation { refreshTokenUser { exp } }')).data).toEqual({ refreshTokenUser: { exp: expect.any(Number) } })
    await refreshed(b)
    expect(b.jar.has(PASS), 'password only').toBe(false)
    await enterCode(a)
    await refreshed(a)
    expect(await a.strategy()).toBe('totp')
    const stolen = withPass(b, pass(a))
    await refreshed(stolen)
    await owesACode(stolen, 'the pass of A in B')
    const copy = withPass(a, pass(a))
    expect((await a.graphql('mutation { logoutUser }')).errors).toBeUndefined()
    expect(await copy.strategy()).toBeNull()
  })
})

describe('C4 a pass that somebody made', () => {
  const claims = (id: string) => {
    const now = Math.floor(Date.now() / 1000)
    return { originalStrategy: 'local-jwt', userId: id, iat: now, exp: now + 7200 }
  }

  it('without a session id, as before this change: refused, a refresh does not mend it, and a code does', async () => {
    const { id, email } = await enrolled(payload)
    const b = await session(email)
    b.jar.set(PASS, sign(claims(id)))
    await owesACode(b, 'no session id')
    expect(read(pass(b)), 'not made new by the refresh').toEqual(expect.not.objectContaining({ sid: expect.anything() }))
    await enterCode(b)
  })

  it('with a wrong session id, whatever its name: refused', async () => {
    const { email } = await enrolled(payload)
    const [other, a] = [await session(email), await session(email)]
    await enterCode(a)
    const real = read(pass(a))
    expect(await withPass(a, sign(real)).strategy(), 'signed again as it was').toBe('totp')
    const names = Object.keys(real).filter((name) => !['originalStrategy', 'userId', 'iat', 'exp'].includes(name))
    expect(names, 'the pass says to which session it belongs').not.toEqual([])
    const theirs = String(read(other.jar.get('payload-token')!).sid)
    for (const name of names) {
      for (const value of [theirs, crypto.randomUUID(), '', null, true, 0, [], {}, [real[name]], { equals: real[name] }, undefined]) {
        await owesACode(withPass(a, sign({ ...real, [name]: value })), `${name}: ${JSON.stringify(value)}`)
      }
    }
  })

  it('of another person, signed with another secret, or not signed: refused', async () => {
    const [p, other] = [await enrolled(payload), await enrolled(payload)]
    const [a, b] = [await session(p.email), await session(other.email)]
    await enterCode(a)
    const real = read(pass(a))
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${pass(a).split('.')[1]}.`
    await owesACode(withPass(b, pass(a)), 'of another person')
    for (const [label, value] of Object.entries({ 'another secret': sign(real, 'x'), unsigned, 'not a cookie of ours': 'x', 'broken json': 'a.b.c', empty: '' })) {
      await owesACode(withPass(a, value), label)
    }
  })
})

// "Sign out" on the two 2-step pages calls the same route as everywhere: it must work for somebody who still owes a code.
describe('L1 signing out before the code', () => {
  const sessions = async (id: string) => (await payload.db.pool.query('SELECT 1 FROM users_sessions WHERE _parent_id = $1', [id])).rowCount
  it.each(['setup', 'verify', 'a new sign-in over an old pass'])('at %s: the session ends on the server and both cookies go', async (where) => {
    const { id, email } = where === 'setup' ? await newStaff(payload, 'editor') : await enrolled(payload)
    const b = await session(email)
    if (where.startsWith('a new')) {
      await enterCode(b)
      await b.login(email)
      expect(b.jar.has(PASS)).toBe(true)
    }
    const other = await session(email)
    const [copy, open] = [withPass(b, b.jar.get(PASS) ?? ''), await sessions(String(id))]
    expect((await b.send('POST', '/users/logout')).status).toBe(200)
    expect([b.jar.get('payload-token') || null, b.jar.get(PASS) || null]).toEqual([null, null])
    expect(await sessions(String(id)), 'only this session').toBe(open! - 1)
    expect((await copy.send('GET', '/users/me')).body.user, 'the cookies, kept').toBeNull()
    expect((await enter(copy, code(1))).body.ok).toBe(false)
    expect((await other.send('GET', '/users/me')).body.user, 'another browser of the same person').not.toBeNull()
  })
})
