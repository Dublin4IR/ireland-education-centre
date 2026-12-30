import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { newEmail, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { atOnce } from './connections.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser, code, PASSWORD, SECRET } from './http'
import { during, hashes, person, signIn, statuses, watchHash, wrong, WRONG } from './signIn.helpers'
import {
  actions, atTheWrite, endedOrWaiting, held, identity, logged, NEW, OFF, printed, query, refusedOn, ROLES, stored, tablesWith, takeAddress, THIEF, tries, withOwnPassword,
} from './staffAccount.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// Who may change a staff login, with hostile input, in races, and what must never be written down or answered. What the
// changes do when all is well: integration.staffAccount.test.ts.

let payload: Payload
let boss: Awaited<ReturnType<typeof staffBrowser>>
let q: ReturnType<typeof query>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  q = query(payload)
  boss = await staffBrowser(payload, 'admin')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => {
  watchHash(undefined)
  hashes.length = 0
})

const patch = (by: Browser, id: string, data: object) => by.send('PATCH', `/users/${id}`, data)
const reset = (by: Browser, id: string) => by.send('POST', `/users/${id}/reset-2fa`)
const login = async (email: string, password?: string) => (await new Browser().login(email, password)).status
const enrolled = async (role: Parameters<typeof newStaff>[1] = 'editor') => {
  const p = await withOwnPassword(payload, role)
  const browser = new Browser()
  await browser.login(p.email, p.password)
  expect((await browser.send('POST', '/setup-totp', { secret: SECRET, token: code() })).body).toEqual({ ok: true })
  return { ...p, browser }
}

describe('who may', () => {
  it('only an Admin with 2-step resets, lets back in or changes a colleague; nothing moves and no password is answered', async () => {
    const [u, away] = [await staffBrowser(payload, 'adviser'), await newStaff(payload, 'adviser')]
    expect((await patch(boss, away.id, OFF)).status).toBe(200)
    const callers: [string, Browser][] = [['a visitor', new Browser()]]
    for (const role of ROLES) if (role !== 'admin') callers.push([role, await staffBrowser(payload, role)])
    const passwordOnly = new Browser()
    await passwordOnly.login((await newStaff(payload, 'admin')).email)
    callers.push(['an Admin without 2-step', passwordOnly])
    const before = [await identity(payload, u.id), await identity(payload, away.id)]
    for (const [name, b] of callers) {
      const answers = [
        await reset(b, u.id),
        await patch(b, u.id, { password: NEW, currentPassword: PASSWORD }),
        await patch(b, u.id, { email: newEmail(), currentPassword: PASSWORD }),
        await patch(b, away.id, { deactivatedAt: null, password: NEW }),
      ]
      expect(answers.map((a) => a.status), name).toEqual([403, 403, 403, 403])
      for (const { body } of answers) expect(body, name).not.toHaveProperty('password')
    }
    expect([await identity(payload, u.id), await identity(payload, away.id)]).toEqual(before)
    expect([await logged(payload, u.id), await logged(payload, away.id)]).toEqual([[], []])
  })

  it('text that is no date switches nobody off and leaves somebody away as they are; the box says how to type a date', async () => {
    const [here, away] = [await staffBrowser(payload, 'editor'), await newStaff(payload, 'adviser')]
    expect((await patch(boss, away.id, OFF)).status).toBe(200)
    const before = [await identity(payload, here.id), await identity(payload, away.id)]
    // The first two are what the date box sends when it cannot read what was typed.
    for (const deactivatedAt of [{ typed: 'x' }, { typed: '31/02/2027' }, 'x', true, 1, [], {}, ['2027-01-01'], `'; DROP TABLE users; --`])
      for (const { id } of [here, away]) {
        const res = await patch(boss, id, { name: 'Changed with it', deactivatedAt })
        refusedOn('deactivatedAt', res, JSON.stringify(deactivatedAt))
        expect(JSON.stringify(res.body)).toContain('25 Jun 2027')
      }
    expect([await identity(payload, here.id), await identity(payload, away.id)]).toEqual(before)
    expect(await here.strategy(), 'still signed in').toBe('totp')
  })

  it('nobody resets themselves, also with the id in capitals: the password stays', async () => {
    for (const id of [boss.id, boss.id.toUpperCase()]) {
      const { status, body } = await reset(boss, id)
      expect([status, 'password' in body]).toEqual([403, false])
    }
    expect(await login(boss.email)).toBe(200)
    expect(await boss.strategy()).toBe('totp')
  })
})

it('L7 only an Admin with 2-step makes a person; the others make neither a person nor a log row', async () => {
  const callers: [string, Browser][] = [['a visitor', new Browser()]]
  for (const role of ROLES) if (role !== 'admin') callers.push([role, await staffBrowser(payload, role)])
  const passwordOnly = new Browser()
  await passwordOnly.login((await newStaff(payload, 'admin')).email)
  callers.push(['an Admin without 2-step', passwordOnly])
  const count = async () => (await q('SELECT (SELECT count(*) FROM users)::int AS people, (SELECT count(*) FROM totp_reset_log)::int AS log'))[0]
  const before = await count()
  for (const [name, b] of callers) expect((await b.send('POST', '/users', { name: 'n', role: 'admin', email: newEmail(), password: PASSWORD })).status, name).toBe(403)
  expect(await count()).toEqual(before)

  // Nor can the request say who made the person, or what is logged.
  const { status, body } = await boss.send('POST', '/users', { name: 'n', role: 'editor', email: newEmail(), password: PASSWORD, reset_by: 'x', resetBy: 'x', action: 'code', createdBy: 'x' })
  expect(status).toBe(201)
  expect(await logged(payload, body.doc.id)).toEqual([{ by: boss.id, action: 'created' }])
})

describe('K1 the password of a reset', () => {
  it('is in no log, no row and no later answer', async () => {
    const u = await newStaff(payload, 'adviser')
    let password = ''
    const later: unknown[] = []
    const text = await printed(payload, async () => {
      password = (await reset(boss, u.id)).body.password
      later.push(await boss.send('GET', `/users/${u.id}?showHiddenFields=true`), await boss.send('GET', '/users?limit=100'), await patch(boss, u.id, { name: 'Later' }), (await reset(boss, u.id)).body)
      await login(u.email, password)
    })
    expect(password).toEqual(expect.stringMatching(/^\S{16}$/))
    expect(text).not.toContain(password)
    expect(JSON.stringify(later)).not.toContain(password)
    expect(await tablesWith(payload, password)).toEqual([])
    expect(await tablesWith(payload, u.email), 'the search finds what is there').toContain('users')
  })

  it('is random: 16 characters out of at least 50, which is 90 bits', async () => {
    const u = await newStaff(payload, 'adviser')
    const made: string[] = []
    for (let i = 0; i < 24; i++) made.push((await reset(boss, u.id)).body.password)
    for (const password of made) expect(password).toEqual(expect.stringMatching(/^\S{16}$/))
    expect(new Set(made).size).toBe(24)
    // 384 characters drawn evenly from 50 show all of them but very few; from 32 (80 bits) they never show 45.
    expect(new Set(made.join('')).size).toBeGreaterThanOrEqual(45)
    for (let at = 0; at < 16; at++) expect(new Set(made.map((p) => p[at])).size, `place ${at + 1}`).toBeGreaterThanOrEqual(8)
  })

  it('two Admins at once: of the passwords answered exactly one works, and only what happened is logged', async () => {
    const second = await staffBrowser(payload, 'admin')
    for (let round = 0; round < 4; round++) {
      const u = await staffBrowser(payload, 'editor')
      const answers = await Promise.all([reset(boss, u.id), reset(second, u.id)])
      const done = answers.filter((a) => a.status === 200)
      expect(done.length).toBeGreaterThan(0)
      for (const a of answers) expect([200, 409]).toContain(a.status)
      const works = await Promise.all(done.map((a) => login(u.email, a.body.password)))
      expect(works.filter((s) => s === 200), 'passwords that work').toHaveLength(1)
      expect(await login(u.email)).toBe(401)
      expect(await actions(payload, u.id)).toEqual([...done.map(() => 'code'), ...done.map(() => 'password')])
    }
  })
})

describe("K5 one's own password or email", () => {
  const CASES: [string, object][] = [
    ['missing', {}],
    ...['', '   ', null, true, 12345678901234, { equals: 'x' }, [], WRONG].map((v): [string, object] => [JSON.stringify(v), { currentPassword: v }]),
  ]

  it('is refused for every role, Admins too, without the current password', async () => {
    for (const role of ROLES) {
      const me = await staffBrowser(payload, role)
      const before = await identity(payload, me.id)
      for (const data of [{ password: NEW }, { email: newEmail() }, { password: NEW, currentPassword: WRONG }, { email: newEmail(), currentPassword: NEW }]) {
        refusedOn('currentPassword', await patch(me, me.id, data), `${role} ${Object.keys(data)}`)
      }
      expect(await identity(payload, me.id), role).toEqual(before)
      expect(await me.strategy(), role).toBe('totp')
    }
  })

  it.each(CASES)('hostile or empty current password: %s', async (_, extra) => {
    const me = await enrolled()
    const before = await identity(payload, me.id)
    for (const data of [{ password: NEW }, { email: newEmail() }, { name: 'With both', password: NEW, email: newEmail() }]) refusedOn('currentPassword', await patch(me.browser, me.id, { ...data, ...extra }))
    refusedOn('currentPassword', await patch(me.browser, me.id, { password: NEW, currentPassword: [me.password] }), 'the right one in a list')
    expect(await identity(payload, me.id)).toEqual(before)
    expect((await stored(payload, me.id)).name).toBe('editor')
  })

  it('no spelling of the id, no list and no GraphQL gets around it', async () => {
    const me = await enrolled('admin')
    const before = await identity(payload, me.id)
    for (const id of [me.id.toUpperCase(), me.id.replaceAll('-', ''), encodeURIComponent(`{${me.id}}`), encodeURIComponent(` ${me.id} `)]) {
      for (const data of [{ password: NEW }, { email: newEmail() }]) expect((await patch(me.browser, id, data)).status, id).toBeGreaterThanOrEqual(400)
    }
    refusedOn('currentPassword', await patch(me.browser, me.id.toUpperCase(), { password: NEW }))
    for (const where of [`where[id][equals]=${me.id}`, `where[email][equals]=${me.email}`]) {
      for (const data of [{ password: NEW }, { email: newEmail() }]) expect((await me.browser.send('PATCH', `/users?${where}`, data)).status, where).toBe(400)
    }
    for (const data of [`password: "${NEW}"`, `email: "${newEmail()}"`, `password: "${NEW}", currentPassword: "${WRONG}"`]) {
      const { errors } = await me.browser.graphql(`mutation { updateUser(id: "${me.id}", data: { ${data} }) { id } }`)
      expect(errors?.length, data).toBeGreaterThan(0)
    }
    expect(await identity(payload, me.id)).toEqual(before)

    const { data } = await me.browser.graphql(`mutation { updateUser(id: "${me.id}", data: { password: "${NEW}", currentPassword: "${me.password}" }) { id } }`)
    expect(data?.updateUser, 'the right one through GraphQL').toEqual({ id: me.id })
    expect(await login(me.email, NEW)).toBe(200)
  })

  it('19 wrong ones and then the right one; the 20th wrong one locks, and then the right one is refused, here and at the login', async () => {
    const me = await enrolled()
    const guess = (currentPassword: string) => patch(me.browser, me.id, { email: newEmail(), currentPassword })
    for (let i = 0; i < 19; i++) refusedOn('currentPassword', await guess(WRONG))
    expect((await guess(me.password)).status, 'after 19').toBe(200)
    refusedOn('currentPassword', await guess(WRONG), 'the 20th')
    refusedOn('currentPassword', await guess(me.password), 'the right one while locked')
    const { email, minutes } = (await q('SELECT email, extract(epoch FROM lock_until - now()) / 60 AS minutes FROM users WHERE id = $1', [me.id]))[0]
    expect(Number(minutes)).toBeGreaterThan(9)
    expect(Number(minutes)).toBeLessThanOrEqual(10)
    expect(await login(email, me.password)).toBe(401)
    await q(`UPDATE users SET lock_until = now() - interval '1 second' WHERE id = $1`, [me.id])
    expect((await guess(me.password)).status, 'after the lock').toBe(200)
  })

  it('wrong ones here and at the login count together', async () => {
    const me = await enrolled()
    for (let i = 0; i < 10; i++) refusedOn('currentPassword', await patch(me.browser, me.id, { password: NEW, currentPassword: WRONG }))
    await wrong({ slug: 'users', email: me.email }, 10)
    expect(await login(me.email, me.password)).toBe(401)
    refusedOn('currentPassword', await patch(me.browser, me.id, { password: NEW, currentPassword: me.password }))
  })

  it('60 wrong ones at once: at most 20 are compared, and the right one after them is refused', async () => {
    const me = await enrolled()
    hashes.length = 0
    const answers = await Promise.all(Array.from({ length: 60 }, () => patch(me.browser, me.id, { password: NEW, currentPassword: WRONG })))
    expect(statuses(answers)).toEqual({ 400: 60 })
    const compared = hashes.filter((h) => h.salt === me.salt).length
    expect(compared, 'compared').toBeGreaterThan(0)
    expect(compared, 'compared').toBeLessThanOrEqual(20)
    refusedOn('currentPassword', await patch(me.browser, me.id, { password: NEW, currentPassword: me.password }))
  })

  it('an Admin cannot clear their own count, however the address is written, but can clear a colleague\'s', async () => {
    const [me, other] = [await enrolled('admin'), await enrolled('admin')]
    await q('UPDATE users SET login_attempts = 7 WHERE id = ANY($1)', [[me.id, other.id]])
    const unlock = (email: string) => me.browser.send('POST', '/users/unlock', { email })
    for (const email of [me.email, me.email.toUpperCase(), ` ${me.email} `]) expect((await unlock(email)).status, email).toBe(403)
    expect(JSON.stringify((await me.browser.graphql(`mutation { unlockUser(email: "${me.email}") }`)).errors)).toContain('Ask another Admin')
    expect(await tries(payload, 'users', me.id)).toBe(7)
    expect((await unlock(other.email)).status).toBe(200)
    expect(await tries(payload, 'users', other.id)).toBe(0)
  })

  it('tries, right or wrong, leave no sign-in row and no session', async () => {
    const me = await enrolled()
    const state = async () => [(await q('SELECT count(*)::int AS n FROM signin_log'))[0].n, await q('SELECT id FROM users_sessions WHERE _parent_id = $1', [me.id])]
    const before = await state()
    refusedOn('currentPassword', await patch(me.browser, me.id, { email: newEmail(), currentPassword: WRONG }))
    const res = await me.browser.fetch('PATCH', `/users/${me.id}`, JSON.stringify({ email: newEmail(), currentPassword: me.password }))
    expect([res.status, res.headers.getSetCookie()]).toEqual([200, []])
    expect(await state()).toEqual(before)
  })

  // A save holds a connection. One that needs a second for its try hangs once enough people save at the same moment.
  it('works with one database connection left', { timeout: 30_000 }, async () => {
    const people = await Promise.all(Array.from({ length: 6 }, () => enrolled()))
    const calls = people.flatMap((p) => [WRONG, p.password].map((currentPassword) => () => patch(p.browser, p.id, { email: newEmail(), currentPassword })))
    expect(await atOnce(payload, calls, 1)).toEqual({ outcome: 'finishes', answers: { 200: 6, 400: 6 }, visitor: 200 })
  })
})

describe('races', () => {
  // The thief has an open session and the old password; the Admin resets while the thief's own change is under way.
  it.each(['while the current password is compared', 'just before the write'])('a reset %s: the password the Admin was given is the one that works', async (when) => {
    const me = await enrolled('adviser')
    let answer: ReturnType<typeof reset> | undefined
    const start = () => (answer = reset(boss, me.id))
    const change = () => patch(me.browser, me.id, { password: 'the-thiefs-choice-9', currentPassword: me.password })
    let changed
    if (when === 'just before the write') changed = await atTheWrite(payload, me.id, change, start)
    else {
      const race = during(me.salt, () => endedOrWaiting(payload, start()))
      changed = await change()
      expect(race.ran, 'the current password was never compared').toBe(true)
    }
    const { status, body } = await answer!
    expect(await login(me.email, me.password), 'the old one').toBe(401)
    if (status === 200) {
      expect(await login(me.email, body.password), 'the one of the reset').toBe(200)
      expect(await login(me.email, 'the-thiefs-choice-9')).toBe(401)
      expect(await stored(payload, me.id)).toMatchObject({ totp_secret: null })
    } else {
      // Told to reload, so nothing of the reset happened and the change stands.
      expect([status, changed.status]).toEqual([409, 200])
      expect(await login(me.email, 'the-thiefs-choice-9')).toBe(200)
      expect(await logged(payload, me.id)).toEqual([])
    }
  })

  it('K12 a held request is compared with the row of the person who sent it, not with whoever has the address now', async () => {
    const me = await enrolled()
    const requests = [held(me.browser, 'PATCH', `/users/${me.id}`), held(me.browser, 'PATCH', `/users/${me.id}`), held(me.browser, 'PATCH', `/users/${me.id}`)]
    await Promise.all(requests.map((r) => r.arrived))
    const { moved, thief } = await takeAddress(payload, 'users', me)
    const before = await identity(payload, me.id)
    refusedOn('currentPassword', await requests[0].send({ password: NEW, currentPassword: THIEF }))
    refusedOn('currentPassword', await requests[1].send({ email: newEmail(), currentPassword: THIEF }))
    expect(await identity(payload, me.id)).toEqual(before)
    expect([await tries(payload, 'users', me.id), await tries(payload, 'users', thief)], 'counted on the same row').toEqual([2, 0])
    expect(await login(moved, me.password)).toBe(200)
    expect(await login(me.email, THIEF)).toBe(200)
    // Their own password is theirs whatever the address is.
    expect([200, 409]).toContain((await requests[2].send({ password: NEW, currentPassword: me.password })).status)
  })
})

describe('K6 the current password is never kept, answered, logged or readable', () => {
  it('after a wrong one, a right one and a save that fails for another reason', async () => {
    const [me, taken] = [await enrolled(), await newStaff(payload, 'editor')]
    const tried = `tried-${crypto.randomUUID()}`
    const chosen = `chosen-${crypto.randomUUID()}`
    const answers: unknown[] = []
    const text = await printed(payload, async () => {
      answers.push(
        await patch(me.browser, me.id, { password: chosen, currentPassword: tried }),
        await patch(me.browser, me.id, { email: taken.email, currentPassword: me.password }),
        await patch(me.browser, me.id, { name: 'Only a name', currentPassword: me.password }),
        await me.browser.send('PATCH', `/users/${me.id}?showHiddenFields=true&select[currentPassword]=true&select[name]=true`, { password: chosen, currentPassword: me.password }),
        await patch(boss, me.id, { name: 'By the Admin', currentPassword: tried }),
        await boss.send('POST', '/users', { name: 'n', role: 'editor', email: newEmail(), password: PASSWORD, currentPassword: tried }),
        await me.browser.send('GET', '/users/me'),
        await me.browser.send('GET', `/users/${me.id}?showHiddenFields=true&select[currentPassword]=true`),
        await boss.send('GET', `/users/${me.id}?showHiddenFields=true`),
      )
    })
    answers.push(await boss.send('GET', `/users?where[currentPassword][equals]=${me.password}`))
    expect((answers as { status: number }[]).slice(0, 6).map((a) => a.status)).toEqual([400, 400, 200, 200, 200, 201])
    for (const secret of [me.password, tried, chosen]) {
      expect(JSON.stringify(answers)).not.toContain(secret)
      expect(text).not.toContain(secret)
      expect(await tablesWith(payload, secret)).toEqual([])
    }
    for (const { body } of (answers as { body: { doc?: object; user?: object } }[]).slice(2)) expect(JSON.stringify(body.doc ?? body.user ?? body)).not.toMatch(/"currentPassword":/)
    expect(await q(`SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name ILIKE '%current%'`)).toEqual([])
    expect(await login(me.email, chosen)).toBe(200)
  })

  it("the box is on one's own page only", () => {
    type Box = { name: string; admin?: { condition?: (data: object, sibling: object, more: object) => boolean } }
    const box = (payload.collections.users.config.flattenedFields as unknown as Box[]).find((f) => f.name === 'currentPassword')
    expect(box, 'the field').toBeDefined()
    const [me, other] = [crypto.randomUUID(), crypto.randomUUID()]
    for (const role of ROLES) {
      const shown = (data: object, operation: string) => !!box!.admin?.condition?.(data, data, { user: { id: me, role, collection: 'users' }, operation, path: ['currentPassword'], blockData: {} })
      expect([shown({ id: me }, 'update'), shown({ id: other }, 'update'), shown({}, 'create')], role).toEqual([true, false, false])
    }
  })
})

it('K7 password and email change for one person at a time, whoever asks', async () => {
  const people = [await newStaff(payload, 'editor'), await newStaff(payload, 'editor')]
  const before = await Promise.all(people.map((p) => identity(payload, p.id)))
  const list = `/users?where[id][in]=${people.map((p) => p.id).join(',')}`
  for (const data of [{ password: NEW }, { email: newEmail() }, { name: 'x', password: NEW }]) {
    for (const path of [list, `/users?where[id][equals]=${people[0].id}`]) {
      const { status, body } = await boss.send('PATCH', path, data)
      expect({ status, body }, JSON.stringify(data)).toMatchObject({ status: 400, body: { errors: [{ message: expect.stringMatching(/one person at a time/) }] } })
    }
  }
  expect(await Promise.all(people.map((p) => identity(payload, p.id)))).toEqual(before)
  expect((await boss.send('PATCH', list, { name: 'Renamed' })).status, 'a name may').toBe(200)
  for (const p of people) expect((await stored(payload, p.id)).name).toBe('Renamed')
})

it('K10 the staff login gives one answer to an unknown address, a wrong password, a locked account and a deactivated one', async () => {
  const [known, locked, codes, off] = await Promise.all(Array.from({ length: 4 }, () => person(payload, 'users')))
  await wrong(locked, 20)
  await q(`UPDATE users SET login_attempts = 5, lock_until = now() + interval '10 minutes' WHERE id = $1`, [codes.id]) // as five wrong codes do
  expect((await patch(boss, off.id, OFF)).status).toBe(200)
  const cases: Record<string, [string, string]> = {
    unknown: [newEmail(), PASSWORD], wrong: [known.email, WRONG], locked: [locked.email, PASSWORD], 'locked, wrong': [locked.email, WRONG],
    'locked by codes': [codes.email, PASSWORD], deactivated: [off.email, PASSWORD], 'deactivated, wrong': [off.email, WRONG],
  }
  for (const [what, [email, password]] of Object.entries(cases)) {
    const { status, json, cookies, retryAfter } = await signIn({ slug: 'users', email }, password)
    expect({ status, json, cookies, retryAfter }, what).toEqual({ status: 401, json: { errors: [{ message: 'The email or password provided is incorrect.' }] }, cookies: [], retryAfter: null })
  }
})

it('K11 on http the staff cookies are not Secure, or nobody could sign in on their own computer', async () => {
  const { cookies } = await signIn(await person(payload, 'users'))
  expect(cookies).toHaveLength(1)
  expect(cookies[0]).not.toMatch(/secure/i)
  expect(payload.collections.users.config.auth.cookies.secure).toBeFalsy() // the 2-step cookie takes this setting
})
