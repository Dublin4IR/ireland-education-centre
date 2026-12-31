import { performance } from 'node:perf_hooks'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { staffBrowser, whileHeld } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser, PASSWORD } from './http'
import { WORDS } from './openedVersion.helpers'
import { NEW, printed, query, stored, tries } from './staffAccount.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: () => undefined })) // no emails here

// P9: the page of a staff member sends the name, email, role and "Deactivated At" it was opened with as `openedVersion`. An old
// page never gives a role back, and a sign-in, which changes the row too, never makes a save fail.
let payload: Payload
type Person = Awaited<ReturnType<typeof staffBrowser>>
let one: Person
let two: Person
let q: ReturnType<typeof query>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1') // each browser has its own address, so the sign-in limit of one address stays out of the way
  q = query(payload)
  ;[one, two] = [await staffBrowser(payload, 'admin'), await staffBrowser(payload, 'admin')]
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})

type Doc = { name: string; email: string; role: string; deactivatedAt: string | null }
const page = async (who: Browser, id: string): Promise<Doc> => (await who.send('GET', `/users/${id}?depth=0`)).body
const versionOf = ({ name, email, role, deactivatedAt }: Doc) => JSON.stringify([name, email, role, deactivatedAt ?? null])
const NONE = Symbol('sends no version')
// The whole form, as the page sends it.
const save = (who: Browser, id: string, opened: Doc, data: object = {}, version: unknown = versionOf(opened)) => {
  const { name, email, role, deactivatedAt } = opened
  return who.send('PATCH', `/users/${id}?depth=0`, { name, email, role, deactivatedAt, ...data, ...(version !== NONE && { openedVersion: version }) })
}
const row = async (id: string) => (await q('SELECT name, email, role, deactivated_at FROM users WHERE id = $1', [id]))[0]
const refused = (res: { status: number; body: { errors?: { message: string }[] } }, label = '') => {
  expect(res.status, `${label} ${JSON.stringify(res.body)}`).toBe(409)
  for (const words of WORDS) expect(res.body.errors?.[0]?.message, label).toMatch(words)
}
const saved = (res: { status: number; body: unknown }, label = '') => expect(res.status, `${label} ${JSON.stringify(res.body)}`).toBe(200)

it.each([
  ['role', { role: 'editor' }],
  ['name', { name: 'Pat Murphy' }],
  ['email', { email: `${crypto.randomUUID()}@test.invalid` }],
  ['Deactivated At', { deactivatedAt: '2001-01-01T00:00:00.000Z' }],
])('another Admin changed the %s: the old page is refused twice and stores nothing, a new one is saved', async (_label, theirs) => {
  const { id } = await newStaff(payload, 'admin')
  const opened = await page(one, id)
  saved(await two.send('PATCH', `/users/${id}`, theirs))
  const now = await row(id)
  for (const time of ['first', 'second']) refused(await save(one, id, opened, { email: 'x@test.invalid' }), time)
  expect(await row(id)).toEqual(now)
  saved(await save(one, id, await page(one, id), { name: 'After a reload' }))
})

it('a sign-in with 2-step in between: the save goes through, and so does the next one from the same page', async () => {
  const { id, email } = await newStaff(payload, 'adviser')
  await new Browser().enrol(email)
  const opened = await page(one, id)
  const { updated_at } = await stored(payload, id)
  const again = new Browser()
  expect((await again.login(email)).status).toBe(200)
  expect((await stored(payload, id)).updated_at, 'the row did change').not.toEqual(updated_at)
  const first = await save(one, id, opened, { name: 'First' })
  saved(first)
  saved(await save(one, id, first.body.doc, { name: 'Second' }))
  refused(await save(one, id, opened, { name: 'Third' }), 'what the page held at first')
  expect((await row(id)).name).toBe('Second')
})

it('one\'s own page: saves one after another, a new password too, and an old page is refused without counting a try', async () => {
  const me = await staffBrowser(payload, 'sales')
  const opened = await page(me, me.id)
  const first = await save(me, me.id, opened, { name: 'Mine' })
  saved(first)
  saved(await save(me, me.id, first.body.doc, { password: NEW, currentPassword: PASSWORD }), 'a password')
  refused(await save(me, me.id, opened, { name: 'Old', password: PASSWORD, currentPassword: 'wrong-password-1' }))
  refused(await save(me, me.id.toUpperCase(), opened, { name: 'Old' }), 'the id in capitals')
  expect(await tries(payload, 'users', me.id)).toBe(0)
  expect((await row(me.id)).name).toBe('Mine')
})

it('one\'s own new password while an Admin changes the name: judged again after the password was checked', async () => {
  const me = await staffBrowser(payload, 'sales')
  const opened = await page(me, me.id)
  const real = payload.db.beginTransaction
  let begun = 0
  const spy = vi.spyOn(payload.db, 'beginTransaction').mockImplementation(async (...args) => {
    if (++begun === 2) await q(`UPDATE users SET name = 'By an Admin' WHERE id = $1`, [me.id])
    return real.apply(payload.db, args)
  })
  try {
    refused(await save(me, me.id, opened, { name: 'Mine', password: NEW, currentPassword: PASSWORD }))
    expect(begun, 'the race did not happen').toBeGreaterThan(1)
  } finally {
    spy.mockRestore()
  }
  expect((await row(me.id)).name).toBe('By an Admin')
  expect((await new Browser().login(me.email)).status, 'the old password stands').toBe(200)
})

it('two at the same moment: one wins', async () => {
  const { id } = await newStaff(payload, 'adviser')
  const opened = await page(one, id)
  const answers = await whileHeld(payload, ['SELECT 1 FROM users WHERE id = $1 FOR UPDATE', id], () => Promise.all([save(one, id, opened, { role: 'editor' }), save(two, id, opened, { role: 'sales' })]))
  expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
  refused(answers.find((a) => a.status === 409)!)
  expect((await row(id)).role).toBe(answers[0].status === 200 ? 'editor' : 'sales')
})

it('two Admins who save each other at the same moment never wait in a circle', async () => {
  for (let i = 0; i < 5; i++) {
    const [a, b] = [await page(one, one.id), await page(one, two.id)]
    const answers = await Promise.all([save(one, two.id, b, { name: `b${i}` }), save(two, one.id, a, { name: `a${i}` })])
    expect(answers.map((x) => x.status), JSON.stringify(answers.map((x) => x.body))).toEqual([200, 200])
  }
})

describe('what comes in is only compared', () => {
  const MARK = 'CANARY9c1d'
  it.each<[string, unknown]>([['words', MARK], ['empty', ''], ['nothing', null], ['a number', 7], ['no', false], ['an object', { a: MARK }], ['SQL', `${MARK}'; DROP TABLE users; --`], ['a zero byte', `${MARK}\u0000`], ['long', MARK.repeat(10_000)]])('%s: refused, kept nowhere', async (_label, value) => {
    const { id } = await newStaff(payload, 'editor')
    const before = await row(id)
    const opened = await page(one, id)
    let res!: Awaited<ReturnType<typeof save>>
    const lines = await printed(payload, async () => void (res = await save(one, id, opened, { role: 'admin' }, value)))
    refused(res)
    expect(JSON.stringify(res.body) + lines).not.toContain(MARK)
    expect(await row(id)).toEqual(before)
  })

  it('the four values as a list are no text: refused; without a value a save is not judged, as before', async () => {
    const { id } = await newStaff(payload, 'editor')
    const opened = await page(one, id)
    refused(await save(one, id, opened, { name: 'x' }, JSON.parse(versionOf(opened))))
    saved(await two.send('PATCH', `/users/${id}`, { name: 'Changed' }))
    const res = await save(one, id, opened, { name: 'A script' }, NONE)
    saved(res)
    const made = await one.send('POST', '/users', { name: 'n', role: 'editor', email: `${crypto.randomUUID()}@test.invalid`, password: NEW, openedVersion: MARK, deactivatedAt: 'x' })
    expect(made.status).toBe(201)
    expect(JSON.stringify([res.body, made.body])).not.toMatch(/openedVersion|CANARY/)
    expect(made.body.doc.deactivatedAt).toBeNull()
  })

  it('who may not save somebody gets one answer for a right and a wrong value, and learns nothing', async () => {
    const { id, email } = await newStaff(payload, 'admin')
    const right = await page(one, id)
    const passwordOnly = new Browser()
    await passwordOnly.login((await newStaff(payload, 'admin')).email)
    for (const role of ['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer', 'visitor', 'without the code'] as const) {
      const who = role === 'visitor' ? new Browser() : role === 'without the code' ? passwordOnly : await staffBrowser(payload, role)
      const answers = [await save(who, id, right), await save(who, id, right, {}, '["a","b","editor",null]'), await save(who, id, right, {}, NONE)]
      expect([403, 404], role).toContain(answers[0].status)
      expect(answers.map((a) => JSON.stringify(a)), role).toEqual(Array(3).fill(JSON.stringify(answers[2])))
    }
    expect((await row(id)).email).toBe(email)
  })
})

it('costs one statement of a few pages, and a refusal is quick', async () => {
  const { id } = await newStaff(payload, 'editor')
  const { prototype } = (payload.db.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client
  const count = async (run: () => Promise<{ status: number; body: unknown }>) => {
    const spy = vi.spyOn(prototype, 'query')
    try {
      saved(await run())
      return spy.mock.calls.length
    } finally {
      spy.mockRestore()
    }
  }
  await save(one, id, await page(one, id), { name: 'warm' })
  let opened = await page(one, id)
  const plain = await count(() => save(one, id, opened, { name: 'plain' }, NONE))
  opened = await page(one, id)
  expect(await count(() => save(one, id, opened, { name: 'judged' }))).toBeLessThanOrEqual(plain + 1)
  const start = performance.now()
  for (let i = 0; i < 40; i++) refused(await save(one, id, opened))
  expect(performance.now() - start).toBeLessThan(4_000)
})
