import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openWindow } from './accountPages.helpers'
import { newAccount, newEmail, PASSWORD, waiting } from './accounts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { anyAddress, post, signIn, statuses, wrong, WRONG } from './signIn.helpers'
import { NEW, resetLink, stored } from './staffAccount.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// M5: after a password reset the new password works at once. Each test says what it was on the base (6908bca).
// Assumed: Payload's address POST /accounts/reset-password { token, password } stays, and so do the limits of today: 10 tries an
// hour for one login from one address, 50 in all from one address, and a lock of 10 minutes after 20 wrong tries.
// Not tested, because the contract does not say it: whether a reset by a staff member clears their 2-step tries too.

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1') // or no address counts
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
beforeEach(() => q('DELETE FROM form_rate'))

type Someone = { slug: 'accounts' | 'users'; email: string }
const student = async (more: object = {}) => {
  const { id, email } = await newAccount(payload, more)
  return { slug: 'accounts' as const, id: String(id), email }
}
const link = ({ slug, email }: Someone) => resetLink(payload, slug, email)
const reset = (token: unknown, password: unknown = NEW, options: Parameters<typeof post>[2] = {}) => post('/accounts/reset-password', { token, password } as object, options)
const from = async (who: Someone, ip: string, password = PASSWORD) => (await signIn(who, password, { ip })).status
const useUp = async (who: Someone, ip: string) => {
  expect(statuses(await wrong(who, 10, { ip }))).toEqual({ 401: 10 })
  expect(await from(who, ip), 'used up').toBe(429)
}
const counted = () => q('SELECT key_hash, hour, count FROM form_rate ORDER BY key_hash, hour')

describe('a reset that works', () => {
  // red on the base
  it('opens the sign-in at once, from every address that had used up its tries, also when the login was locked', async () => {
    const [who, home, library] = [await student(), anyAddress(), anyAddress()]
    await useUp(who, home)
    await useUp(who, library) // 20 wrong ones: the lock of 10 minutes too
    expect((await reset(await link(who), NEW, { ip: home })).status).toBe(200)
    expect([await from(who, home, NEW), await from(who, library, NEW)]).toEqual([200, 200])
  })

  // red on the base
  it('gives ten new tries, not more, and the old password is none of them', async () => {
    const [who, ip] = [await student(), anyAddress()]
    await useUp(who, ip)
    expect((await reset(await link(who))).status).toBe(200)
    expect(await from(who, ip)).toBe(401)
    expect(statuses(await wrong(who, 11, { ip }))).toEqual({ 401: 9, 429: 2 })
  })

  // green on the base
  it('never the total of the address: the 50th try from there is taken, the 51st is not, not even with the new password', async () => {
    const [who, ip] = [await student(), anyAddress()]
    await useUp(who, ip)
    const nobody = (n: number) => Promise.all(Array.from({ length: n }, () => signIn({ slug: 'accounts', email: newEmail() }, WRONG, { ip })))
    expect(statuses(await nobody(39))).toEqual({ 401: 39 })
    expect((await reset(await link(who), NEW, { ip })).status).toBe(200)
    expect(statuses(await nobody(1)), 'the 50th').toEqual({ 401: 1 })
    expect(statuses(await nobody(1)), 'the 51st').toEqual({ 429: 1 })
    expect(await from(who, ip, NEW)).toBe(429)
    expect(await from(who, anyAddress(), NEW), 'from elsewhere').toBe(200)
  })

  // green on the base
  it('never another login: not a second student at the same address, and not the staff login with the same email', async () => {
    const ip = anyAddress()
    const [who, other, colleague] = [await student(), await student(), { slug: 'users' as const, ...(await newStaff(payload, 'editor')) }]
    const twin = await student({ email: colleague.email })
    for (const one of [who, other, twin, colleague]) await useUp(one, ip)
    expect((await reset(await link(who), NEW, { ip })).status).toBe(200)
    expect((await reset(await link(twin), NEW, { ip })).status).toBe(200)
    expect([await from(other, ip), await from(colleague, ip)]).toEqual([429, 429])
  })
})

describe('a reset that fails clears nothing', () => {
  // The way it fails: gets a fresh link of this student and returns the answer.
  const FAILS: [string, (token: string, id: string) => Promise<{ status: number }>][] = [
    ['a link that is too old', async (token, id) => (await q(`UPDATE accounts SET reset_password_expiration = now() - interval '1 second' WHERE id = $1`, [id]), reset(token))],
    ['an invented link', () => reset('0'.repeat(40))],
    ['a link that is no text', () => reset({ not_equals: '' })],
    ['an empty link', () => reset('')],
    ['no link', () => reset(undefined)],
    ['a weak password', (token) => reset(token, 'short')],
    ['an empty password', (token) => reset(token, '')],
    ['a password of spaces', (token) => reset(token, ' '.repeat(20))],
    ['no password', (token) => post('/accounts/reset-password', { token })],
    ['a password that is no text', (token) => reset(token, { length: 20 })],
    ['from another site', (token) => reset(token, NEW, { headers: { origin: 'https://evil.test.invalid' } })],
    ['not sent as JSON', (token) => post('/accounts/reset-password', new URLSearchParams({ token, password: NEW }), { documented: false })],
    ['the link of a student at the door for staff', (token) => post('/users/reset-password', { token, password: NEW }, { documented: false })],
  ]
  // green on the base
  it.each(FAILS)('%s', async (_, fail) => {
    const [who, ip] = [await student(), anyAddress()]
    await useUp(who, ip)
    const token = await link(who)
    const [tries, row] = [await counted(), await stored(payload, who.id, 'accounts')]
    const { status } = await fail(token, who.id)
    expect(status).toBeGreaterThanOrEqual(400)
    expect(status).toBeLessThan(500)
    expect(await counted()).toEqual(tries)
    const { hash, login_attempts: attempts, lock_until: lock } = await stored(payload, who.id, 'accounts')
    expect({ hash, attempts, lock }).toEqual({ hash: row.hash, attempts: row.login_attempts, lock: row.lock_until })
    expect(await from(who, ip)).toBe(429)
  })

  // green on the base
  it('a used link: the tries made after the reset stay used up', async () => {
    const [who, ip] = [await student(), anyAddress()]
    const token = await link(who)
    expect((await reset(token)).status).toBe(200)
    await useUp(who, ip)
    const tries = await counted()
    const again = await reset(token, 'a-third-fake-password-3')
    expect([again.status, await counted()]).toEqual([403, tries])
    expect(await from(who, ip, NEW)).toBe(429)
  })

  // green on the base. The row is refused at the very end, after everything a hook may have done.
  it('a reset that the database refuses at the last moment', async () => {
    const [who, ip] = [await student(), anyAddress()]
    await useUp(who, ip)
    const [token, tries] = [await link(who), await counted()]
    await q(`CREATE FUNCTION r4b_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused by a test'; END $$`)
    await q(`CREATE CONSTRAINT TRIGGER r4b_refuse AFTER UPDATE ON accounts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.id = '${who.id}') EXECUTE FUNCTION r4b_refuse()`)
    try {
      expect((await reset(token).catch(() => ({ status: 500 }))).status).toBeGreaterThanOrEqual(500)
    } finally {
      await q('DROP FUNCTION r4b_refuse() CASCADE')
    }
    expect(await counted()).toEqual(tries)
    expect(await from(who, ip)).toBe(429)
  })
})

describe('the sentence on the sign-in page is the true one', () => {
  const said = async (ip: string, who: Someone, password: string) => {
    const browser = Object.assign(new Browser(), { address: ip })
    const tab = await openWindow()
    try {
      await tab.open(browser, '/account/sign-in')
      tab.fill({ email: who.email, password })
      const before = tab.text()
      tab.press('Sign in')
      await vi.waitFor(() => expect(tab.text()).not.toBe(before), 10_000)
      await vi.waitFor(() => expect(tab.window.document.querySelector('[role=alert]')?.textContent).toBeTruthy(), 10_000)
      return tab.text()!
    } finally {
      await tab.close()
    }
  }

  // The page cannot tell a locked login from a wrong password without telling who has an account. So one sentence stands under both,
  // and under a wrong password for an address that has no account: it must be true for each.
  const SENTENCE = 'After 10 wrong tries you may have to wait up to an hour. A new password works at once.'
  it('too many tries from here, a locked login and an address without an account: up to an hour, and nothing about 20 or 10 minutes', async () => {
    const [who, locked, ip] = [await student(), await student(), anyAddress()]
    await useUp(who, ip)
    expect(statuses(await wrong(locked, 20))).toEqual({ 401: 20 })
    const [here, lock, nobody] = [await said(ip, who, PASSWORD), await said(anyAddress(), locked, PASSWORD), await said(anyAddress(), { slug: 'accounts', email: newEmail() }, PASSWORD)]
    for (const text of [here, lock]) {
      expect(text).toContain(SENTENCE)
      expect(text).not.toMatch(/10 minutes|\b20\b/)
    }
    expect(here).toContain('Too many tries.')
    expect(nobody).toBe(lock)
  })

  it('"at once" also holds where the whole address is used up: the reset itself signs the person in', async () => {
    const [who, ip] = [await student(), anyAddress()]
    await useUp(who, ip)
    await Promise.all(Array.from({ length: 40 }, () => signIn({ slug: 'accounts', email: newEmail() }, WRONG, { ip })))
    const browser = new Browser()
    const { status, cookies } = await reset(await link(who), NEW, { ip, browser })
    expect([status, cookies.length]).toEqual([200, 1])
    expect(await from(who, ip, NEW), 'the address is still used up').toBe(429)
  })
})
