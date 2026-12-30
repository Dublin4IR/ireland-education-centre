import type { Payload } from 'payload'
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { newAccount, newEmail, PASSWORD, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { atOnce } from './connections.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser, code, SECRET } from './http'
import { anyAddress, signIn, statuses, wrong, WRONG } from './signIn.helpers'
import { NEW, OFF, withoutLog } from './staffAccount.helpers'
import { enrolled, enter, session, wrongCode } from './totp.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// L6: an Admin's unlock, 2-step reset or new password really lets a colleague in: the used up tries per visitor address (10 an hour
// for one login, 10 for one person's codes) are over too, from every address. The 50 of an address and everybody else's stay.

let payload: Payload
let boss: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  boss = await staffBrowser(payload, 'admin')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => q('DELETE FROM form_rate'))

const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
type Someone = { id: string; email: string }
type Slug = 'users' | 'accounts'
const patch = (by: Browser, id: string, data: object) => by.send('PATCH', `/users/${id}`, data)
const unlock = (by: Browser, email: unknown) => by.send('POST', '/users/unlock', { email })
const reset = (by: Browser, id: string) => by.send('POST', `/users/${id}/reset-2fa`)
const ok = <T extends { status: number }>(answer: T) => (expect(answer.status).toBe(200), answer)

// Ten wrong passwords from this address; the right one is refused there from now on.
const useUp = async ({ email }: { email: string }, ip: string, slug: Slug = 'users') => {
  expect(statuses(await wrong({ slug, email }, 10, { ip }))).toEqual({ 401: 10 })
  expect(await from(email, ip, PASSWORD, slug), 'used up').toBe(429)
}
const from = async (email: string, ip: string, password: string = PASSWORD, slug: Slug = 'users') => (await signIn({ slug, email }, password, { ip })).status

// Each gives the password that works afterwards.
const WAYS: [string, (p: Someone) => Promise<string>][] = [
  ['Force Unlock', async ({ email }) => (ok(await unlock(boss, email)), PASSWORD)],
  ['Force Unlock, the email in capitals and with spaces', async ({ email }) => (ok(await unlock(boss, ` ${email.toUpperCase()} `)), PASSWORD)],
  ['unlockUser over GraphQL', async ({ email }) => (expect((await boss.graphql(`mutation { unlockUser(email: "${email}") }`)).errors).toBeUndefined(), PASSWORD)],
  ['Reset 2-step login', async ({ id }) => ok(await reset(boss, id)).body.password],
  ['a new password', async ({ id }) => (ok(await patch(boss, id, { password: NEW })), NEW)],
  ['a new password, the id in capitals', async ({ id }) => (ok(await patch(boss, id.toUpperCase(), { password: NEW })), NEW)],
  ['a new password over GraphQL', async ({ id }) => (expect((await boss.graphql(`mutation { updateUser(id: "${id}", data: { password: "${NEW}" }) { id } }`)).errors).toBeUndefined(), NEW)],
  ['letting somebody back in', async ({ id }) => (ok(await patch(boss, id, OFF)), ok(await patch(boss, id, { deactivatedAt: null, password: NEW })), NEW)],
]

describe('the tries of that person are over', () => {
  it.each(WAYS)('%s: the password works at once, from both addresses that had used up theirs', async (_, run) => {
    const [p, home, office] = [await enrolled(payload), anyAddress(), anyAddress()]
    await useUp(p, home)
    await useUp(p, office) // the 20th wrong one: the lock of the person too
    const password = await run(p)
    expect([await from(p.email, home, password), await from(p.email, office, password)]).toEqual([200, 200])
  })

  it.each(WAYS)('%s: ten new tries, not more', async (_, run) => {
    const [p, home] = [await enrolled(payload), anyAddress()]
    await useUp(p, home)
    await run(p)
    expect(statuses(await wrong({ slug: 'users', email: p.email }, 12, { ip: home }))).toEqual({ 401: 10, 429: 2 })
  })

  it.each(WAYS)('%s: 2-step codes work again too, from both addresses', async (_, run) => {
    const [p, home, office] = [await enrolled(payload), anyAddress(), anyAddress()]
    const before = await session(p.email)
    for (const ip of [home, office]) {
      expect(statuses(await Promise.all(Array.from({ length: 10 }, () => enter(before, wrongCode(), { ip }))))).toEqual({ 200: 10 })
      expect((await enter(before, wrongCode(), { ip })).status, 'used up').toBe(429)
    }
    const password = await run(p)
    const enterNew = async () => {
      const b = new Browser()
      expect((await b.login(p.email, password)).status).toBe(200)
      return b
    }
    let browser = await enterNew()
    if ((await browser.strategy()) === 'local-jwt') {
      // The setup is open: 2-step starts again.
      expect((await enter(browser, code(), { path: '/setup-totp', more: { secret: SECRET } })).body).toEqual({ ok: true })
      browser = await enterNew()
    }
    expect((await enter(browser, wrongCode(), { ip: home })).status, 'at home').toBe(200)
    // The person's own lock after 5 wrong codes is another matter: an unlock ends it, a new password need not.
    await q('UPDATE totp_attempts SET attempts = 0, lock_until = NULL WHERE id = $1', [p.id])
    expect((await enter(browser, code(1), { ip: office })).body, 'in the office').toEqual({ ok: true })
  })

  // An Admin who corrects a mistyped address: the person has been trying with the right one all morning.
  it('a new password together with a new email: the login with the new address is open', async () => {
    const [p, email, home] = [await enrolled(payload), newEmail(), anyAddress()]
    await useUp({ email }, home)
    ok(await patch(boss, p.id, { email, password: NEW }))
    expect(await from(email, home, NEW)).toBe(200)
  })
})

// M5: the link in the email does the same for the login it belongs to, and for nothing else.
describe('a new password by the link in the email', () => {
  const linkFor = (p: { email: string }, slug: Slug) => payload.forgotPassword({ collection: slug, data: { email: p.email }, disableEmail: true })
  const choose = async (slug: Slug, token: string, password = NEW) => (await new Browser().send('POST', `/${slug}/reset-password`, { token, password })).status

  it.each(['accounts', 'users'] as const)('%s: works at once, from every address that had used up its tries', async (slug) => {
    const p = slug === 'users' ? await enrolled(payload) : await newAccount(payload)
    const [home, office] = [anyAddress(), anyAddress()]
    await useUp(p, home, slug)
    await useUp(p, office, slug)
    expect(await choose(slug, await linkFor(p, slug))).toBe(200)
    expect([await from(p.email, home, NEW, slug), await from(p.email, office, NEW, slug)]).toEqual([200, 200])
  })

  it('the total of the address and the tries of everybody else stay', async () => {
    const [p, other, home] = [await newAccount(payload), await newAccount(payload), anyAddress()]
    await useUp(other, home, 'accounts')
    await useUp(p, home, 'accounts')
    const total = async () => Math.max(...(await q('SELECT count FROM form_rate')).map((r) => r.count as number))
    expect(await total()).toBe(20)
    expect(await choose('accounts', await linkFor(p, 'accounts'))).toBe(200)
    expect(await total()).toBe(20)
    expect(await from(other.email, home, PASSWORD, 'accounts')).toBe(429)
  })

  it('a reset that fails clears nothing', async () => {
    const [p, home] = [await newAccount(payload), anyAddress()]
    await useUp(p, home, 'accounts')
    const token = await linkFor(p, 'accounts')
    const before = await q('SELECT * FROM form_rate ORDER BY key_hash')
    expect(await choose('accounts', 'not-a-link')).toBe(403)
    expect(await choose('accounts', token, 'short')).toBe(400)
    expect(await q('SELECT * FROM form_rate ORDER BY key_hash')).toEqual(before)
    expect(await from(p.email, home, PASSWORD, 'accounts')).toBe(429)
  })

  // Or whoever reads the mailbox of a colleague could guess 2-step codes without end.
  it('staff: the used up tries of 2-step codes stay', async () => {
    const [p, home] = [await enrolled(payload), anyAddress()]
    const before = await session(p.email)
    for (let i = 0; i < 10; i++) await enter(before, wrongCode(), { ip: home })
    expect(await choose('users', await linkFor(p, 'users'))).toBe(200)
    const b = new Browser()
    expect((await b.login(p.email, NEW)).status).toBe(200)
    expect((await enter(b, wrongCode(), { ip: home })).status).toBe(429)
  })
})

describe('what stays', () => {
  it.each(WAYS)('%s: the 50 of the address', async (_, run) => {
    const [p, ip] = [await enrolled(payload), anyAddress()]
    await useUp(p, ip)
    const nobody = (n: number) => Promise.all(Array.from({ length: n }, () => signIn({ slug: 'users', email: newEmail() }, WRONG, { ip })))
    expect(statuses(await nobody(39))).toEqual({ 401: 39 })
    const password = await run(p)
    expect(statuses(await nobody(1)), 'the 50th').toEqual({ 401: 1 })
    expect(statuses(await nobody(1)), 'the 51st').toEqual({ 429: 1 })
    expect(await from(p.email, ip, password), 'from there not even this person').toBe(429)
    expect(await from(p.email, anyAddress(), password), 'from elsewhere').toBe(200)
  })

  it.each(WAYS)('%s: the counts of a colleague, and of a student with the same email', async (_, run) => {
    const [p, other, ip] = [await enrolled(payload), await enrolled(payload), anyAddress()]
    await newAccount(payload, { email: p.email })
    await useUp(p, ip)
    await useUp(other, ip)
    await useUp(p, ip, 'accounts')
    const theirs = await session(other.email)
    const second = anyAddress() // for codes: the first address is near its 50
    await Promise.all(Array.from({ length: 10 }, () => enter(theirs, wrongCode(), { ip: second })))
    await run(p)
    expect([await from(other.email, ip), await from(p.email, ip, PASSWORD, 'accounts')]).toEqual([429, 429])
    expect((await enter(theirs, wrongCode(), { ip: second })).status).toBe(429)
  })
})

describe('nothing is cleared', () => {
  const locked = async () => {
    const [p, ip] = [await enrolled(payload), anyAddress()]
    await useUp(p, ip)
    return { ...p, ip }
  }
  const stillLocked = async ({ email, ip }: { email: string; ip: string }, label: string) => expect(await from(email, ip), label).toBe(429)

  it('by anybody but an Admin with 2-step', async () => {
    const p = await locked()
    const passwordOnly = await session((await newStaff(payload, 'admin')).email)
    const student = new Browser()
    await student.send('POST', '/accounts/login', { email: (await newAccount(payload)).email, password: PASSWORD })
    const callers: [string, Browser][] = [['a visitor', new Browser()], ['a student', student], ['an Admin without 2-step', passwordOnly]]
    for (const role of ['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const) callers.push([role, await staffBrowser(payload, role)])
    for (const [name, b] of callers) {
      expect([(await unlock(b, p.email)).status, (await reset(b, p.id)).status, (await patch(b, p.id, { password: NEW })).status], name).toEqual([403, 403, 403])
      expect((await b.graphql(`mutation { unlockUser(email: "${p.email}") }`)).errors?.length, name).toBeGreaterThan(0)
      await stillLocked(p, name)
    }
  })

  it('by an unlock, reset or save that is refused or rolled back', async () => {
    const [p, taken] = [await locked(), await newStaff(payload, 'editor')]
    expect((await patch(boss, p.id, { password: 'elevenchars' })).status, 'too short').toBe(400)
    expect((await patch(boss, p.id, { password: NEW, email: taken.email })).status, 'the address is taken').toBe(400)
    expect((await patch(boss, p.id, { password: NEW, role: 'boss' })).status, 'no such role').toBe(400)
    expect((await boss.send('PATCH', `/users?where[id][equals]=${p.id}`, { password: NEW })).status, 'as a list').toBe(400)
    await stillLocked(p, 'after refused saves')
    await withoutLog(payload, async () => {
      expect([(await reset(boss, p.id)).status, (await patch(boss, p.id, { password: NEW })).status], 'rolled back at the log').toEqual([500, 500])
    })
    await stillLocked(p, 'after the rolled back ones')
    for (const email of ['', '%', '*', newEmail(), null, 1, [p.email], { equals: p.email }, { like: '%' }]) {
      const { status } = await unlock(boss, email)
      expect(status, JSON.stringify(email)).toBeGreaterThanOrEqual(400)
      expect(status, JSON.stringify(email)).toBeLessThan(500)
    }
    await stillLocked(p, 'after hostile unlocks')
  })

  it('by a save without a password', async () => {
    const p = await locked()
    for (const data of [{ name: 'Another name' }, { role: 'sales' }, { password: '' }, { password: null }]) await patch(boss, p.id, data)
    await stillLocked(p, 'a name, a role, an empty password')
  })

  it('for oneself: not by an unlock, a reset or a new password of one\'s own', async () => {
    const [me, ip] = [await staffBrowser(payload, 'admin'), anyAddress()]
    await useUp(me, ip)
    expect([(await unlock(me, me.email)).status, (await unlock(me, ` ${me.email.toUpperCase()} `)).status, (await reset(me, me.id)).status]).toEqual([403, 403, 403])
    expect(await from(me.email, ip)).toBe(429)
    ok(await patch(me, me.id, { password: NEW, currentPassword: PASSWORD }))
    expect(await from(me.email, ip, NEW), 'after a new password of their own').toBe(429)
  })
})

it('what is kept names no person and no address, and no plain hash of them', async () => {
  const [{ id, email }, ip] = [await enrolled(payload), anyAddress()]
  const browser = await session(email)
  const tables = (await q(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`)).map((t) => t.name as string)
  const rows = async () => {
    const all: { table: string; row: string }[] = []
    for (const table of tables) for (const { row } of await q(`SELECT t::text AS row FROM "${table}" t`)) all.push({ table, row })
    return all
  }
  const before = new Set((await rows()).map((r) => r.table + r.row))
  await signIn({ slug: 'users', email }, WRONG, { ip })
  await enter(browser, wrongCode(), { ip })
  const added = (await rows()).filter((r) => !before.has(r.table + r.row))
  expect(added.filter((r) => r.table === 'form_rate').length, 'something is kept').toBeGreaterThan(0)

  const names = [id, email, `users ${email}`, `users:${email}`, `2-step ${id}`, ip]
  const texts = [...names, ...[email, id, `users ${email}`, `2-step ${id}`].flatMap((who) => ['', ' ', ':', '|', '-'].flatMap((s) => [ip + s + who, who + s + ip]))]
  const plain = texts.flatMap((text) => ['md5', 'sha1', 'sha256', 'sha512'].flatMap((how) => (['hex', 'base64', 'base64url'] as const).map((as) => createHash(how).update(text).digest(as))))
  const KNOWN = ['users', 'users_sessions', 'signin_log', 'totp_attempts'] // these name the person already, and rightly
  for (const { table, row } of added) {
    for (const secret of [ip, ...plain]) expect(row.includes(secret), `${table}: ${row}`).toBe(false)
    if (!KNOWN.includes(table)) for (const who of [id, email]) expect(row.includes(who), `${table} names the person: ${row}`).toBe(false)
  }
})

describe('at the same moment', () => {
  it('wrong passwords, unlocks and a new password together: no server error, and the person gets in', async () => {
    const [p, ips] = [await enrolled(payload), Array.from({ length: 3 }, anyAddress)]
    const wrongs = ips.flatMap((ip) => Array.from({ length: 12 }, () => signIn({ slug: 'users' as const, email: p.email }, WRONG, { ip })))
    const answers = await Promise.all([...wrongs, ...Array.from({ length: 4 }, () => unlock(boss, p.email)), patch(boss, p.id, { password: NEW })])
    expect(answers.map((a) => a.status).filter((s) => s >= 500)).toEqual([])
    expect((await unlock(boss, p.email)).status).toBe(200)
    // The new password may have lost against somebody else's change (409); then the old one stands.
    const password = answers.at(-1)!.status === 200 ? NEW : PASSWORD
    for (const ip of ips) expect(await from(p.email, ip, password)).toBe(200)
  })

  it('works with one database connection left', { timeout: 30_000 }, async () => {
    const people = await Promise.all(Array.from({ length: 9 }, () => newStaff(payload, 'editor')))
    const calls = people.map((p, i) => () => (i % 3 === 0 ? unlock(boss, p.email) : i % 3 === 1 ? reset(boss, p.id) : patch(boss, p.id, { password: NEW })))
    expect(await atOnce(payload, calls, 1)).toEqual({ outcome: 'finishes', answers: { 200: 9 }, visitor: 200 })
  })
})
