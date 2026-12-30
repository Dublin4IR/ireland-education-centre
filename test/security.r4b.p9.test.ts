import type { Payload } from 'payload'
import { inspect } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { studentBrowser } from './accountPages.helpers'
import { waiting } from './accounts.helpers'
import { staffBrowser, whileHeld } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser, PASSWORD } from './http'
import { WORDS } from './openedVersion.helpers'
import { during, signIn, watchHash, wrong } from './signIn.helpers'
import { NEW } from './staffAccount.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// P9: an old page never gives a role back. Each test says what it was on the base (6908bca).
// Assumed, all from "Settled before the start": a save of `users` carries `openedVersion`, the text
// JSON.stringify([name, email, role, deactivatedAt]) of the row its page was opened with. Different: 409 with the words of the other
// saves and nothing stored. Missing: not judged.

type Row = { id: string; name: string; email: string; role: string; deactivatedAt: string | null }
let payload: Payload
let one: Awaited<ReturnType<typeof staffBrowser>>
let two: typeof one
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  one = await staffBrowser(payload, 'admin')
  two = await staffBrowser(payload, 'admin')
})
afterAll(() => payload.destroy())

const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const rowOf = async (id: string) => (await q('SELECT * FROM users WHERE id = $1', [id]))[0]
const page = async (who: Browser, id: string): Promise<Row> => {
  const { id: same, name, email, role, deactivatedAt } = (await who.send('GET', `/users/${id}?depth=0`)).body
  return { id: same, name, email, role, deactivatedAt: deactivatedAt ?? null }
}
const versionOf = ({ name, email, role, deactivatedAt }: Row) => JSON.stringify([name, email, role, deactivatedAt])
const NONE = Symbol('sent without the value')
// The staff form sends the whole form, not only what was typed.
const save = (who: Browser, opened: Row, typed: Partial<Row> & { password?: string; currentPassword?: string }, version: unknown = versionOf(opened), query = '?depth=0') => {
  const { id, ...fields } = opened
  return who.send('PATCH', `/users/${id}${query}`, { ...fields, ...typed, ...(version === NONE ? {} : { openedVersion: version }) })
}
const colleague = async (role: Parameters<typeof newStaff>[1] = 'admin') => (await newStaff(payload, role)).id as string
const ok = <T extends { status: number; body: unknown }>(answer: T) => (expect(answer.status, JSON.stringify(answer.body)).toBe(200), answer)
const refused = (answer: { status: number; body: { errors?: { message: string }[] } }, label?: string) => {
  expect(answer.status, `${label ?? ''} ${JSON.stringify(answer.body)}`).toBe(409)
  for (const word of WORDS) expect(answer.body.errors?.[0].message, label).toMatch(word)
}

describe('a page opened before somebody else changed the person', () => {
  const CHANGES: [string, Partial<Row>][] = [
    ['the role', { role: 'editor' }],
    ['the name', { name: 'Another Name' }],
    ['the email', { email: 'set below' }],
    ['"Deactivated At"', { deactivatedAt: '2026-12-01T00:00:00.000Z' }],
  ]
  // red on the base: 200, and for the role the colleague is Admin again. For "Deactivated At" the base answers 400 with words
  // about letting the person back in, which nobody wanted: nothing is stored there either, but the sentence is not the true one.
  it.each(CHANGES)('%s: refused with the words of the other saves, and nothing is stored', async (what, change) => {
    const id = await colleague()
    const opened = await page(one, id)
    ok(await two.send('PATCH', `/users/${id}`, what === 'the email' ? { email: `n-${crypto.randomUUID()}@test.invalid` } : change))
    const before = await rowOf(id)
    const typed = what === 'the name' ? { email: `t-${crypto.randomUUID()}@test.invalid` } : { name: 'Typed on the old page' }
    refused(await save(one, opened, typed))
    expect(await rowOf(id)).toEqual(before)
    // After a reload it goes through, and keeps what the colleague did.
    ok(await save(one, await page(one, id), typed))
    expect(await rowOf(id)).toMatchObject({ role: before.role, deactivated_at: before.deactivated_at })
  })

  // red on the base
  it('the same with the id in capitals, with ?select=, and when only the one typed box is sent', async () => {
    const id = await colleague()
    const opened = await page(one, id)
    ok(await two.send('PATCH', `/users/${id}`, { role: 'editor' }))
    const before = await rowOf(id)
    refused(await save(one, { ...opened, id: id.toUpperCase() }, { name: 'x1' }), 'capitals')
    refused(await save(one, opened, { name: 'x2' }, versionOf(opened), '?select[name]=true'), 'select')
    refused(await one.send('PATCH', `/users/${id}`, { name: 'x3', openedVersion: versionOf(opened) }), 'one box')
    expect(await rowOf(id)).toEqual(before)
  })

  // red on the base: the name is stored (the role stays Editor there too, because an Editor may not set it)
  it("somebody's own page too: an Admin made Editor meanwhile is told so when they save their name", async () => {
    const me = await staffBrowser(payload, 'admin')
    const opened = await page(me, me.id)
    ok(await two.send('PATCH', `/users/${me.id}`, { role: 'editor' }))
    const before = await rowOf(me.id)
    refused(await save(me, opened, { name: 'My New Name' }))
    expect(await rowOf(me.id)).toEqual(before)
  })

  // red on the base. Changed there and back again is no change: that page shows what is true.
  it('changed and changed back: the page is right again', async () => {
    const id = await colleague()
    const opened = await page(one, id)
    ok(await two.send('PATCH', `/users/${id}`, { role: 'editor' }))
    refused(await save(one, opened, { name: 'too early' }))
    ok(await two.send('PATCH', `/users/${id}`, { role: 'admin' }))
    ok(await save(one, opened, { name: 'now right' }))
  })
})

describe('a page that is still right', () => {
  // green on the base
  it('a sign-in, wrong passwords, a sign-out and 2-step set up in between never refuse a save', async () => {
    const { id, email } = await newStaff(payload, 'editor')
    const opened = await page(one, id)
    const them = new Browser()
    const steps: [string, () => Promise<unknown>][] = [
      ['a sign-in', () => signIn({ slug: 'users', email })],
      ['wrong passwords', () => wrong({ slug: 'users', email }, 3)],
      ['2-step set up', () => them.enrol(email)],
      ['their own 2-step sign-in used', () => them.send('GET', '/users/me')],
      ['a sign-out', () => them.send('POST', '/users/logout')],
      ['a link for a new password', () => payload.forgotPassword({ collection: 'users', data: { email }, disableEmail: true })],
      ['2-step taken away by a colleague', () => two.send('POST', `/users/${id}/reset-2fa`)],
    ]
    for (const [what, step] of steps) {
      await step()
      const answer = await save(one, opened, {})
      expect(answer.status, `${what}: ${JSON.stringify(answer.body)}`).toBe(200)
    }
  })

  // green on the base
  it('own saves one after another, each with what the last answer said; also for somebody switched off and odd names', async () => {
    const id = await colleague('sales')
    let now = await page(one, id)
    const steps: Partial<Row>[] = [{ name: `Zoë "O'Brien" \\ </script> \u2028 \u{1F600}` }, { role: 'editor' }, { email: `N-${crypto.randomUUID()}@Test.Invalid` }, { deactivatedAt: '2026-12-01T00:00:00.000Z' }, { name: 'Gone but renamed' }]
    for (const typed of steps) {
      const { doc } = ok(await save(one, now, typed)).body
      now = { id, name: doc.name, email: doc.email, role: doc.role, deactivatedAt: doc.deactivatedAt ?? null }
      expect(await page(one, id), 'the answer says what is stored').toEqual(now)
    }
  })

  // green on the base
  it('without the value a save is not judged, as our scripts and "Edit many" send it', async () => {
    const id = await colleague('sales')
    const opened = await page(one, id)
    ok(await two.send('PATCH', `/users/${id}`, { name: 'By two' }))
    ok(await save(one, opened, { name: 'By a script' }, NONE))
    expect((await rowOf(id)).name).toBe('By a script')
  })

  // green on the base: this guards what every way of sending it leaves behind
  it('making a new person and "Edit many" with the value: an ordinary answer, and it is kept nowhere', async () => {
    const MARK = 'CANARYmany'
    const made = await one.send('POST', '/users?depth=0', { name: 'New', role: 'sales', email: `c-${crypto.randomUUID()}@test.invalid`, password: PASSWORD, openedVersion: MARK })
    expect(made.status).toBe(201)
    expect(JSON.stringify(made.body)).not.toContain(MARK)
    const many = await one.send('PATCH', `/users?where[id][in]=${made.body.doc.id}`, { name: 'Many', openedVersion: MARK })
    expect(many.status).toBeLessThan(500)
    expect(JSON.stringify(many.body)).not.toContain(MARK)
    expect(JSON.stringify(await rowOf(made.body.doc.id))).not.toContain(MARK)
  })
})

describe('at the same moment', () => {
  // red on the base: both are stored, the later one over the other
  it('two saves from the same page state: one is stored, the other hears it', async () => {
    for (let round = 0; round < 5; round++) {
      const id = await colleague('sales')
      const opened = await page(one, id)
      const answers = await Promise.all([save(one, opened, { name: 'By one' }), save(two, opened, { name: 'By two' })])
      expect(answers.map((a) => a.status).sort(), JSON.stringify(answers.map((a) => a.body))).toEqual([200, 409])
      expect((await rowOf(id)).name).toBe(answers[0].status === 200 ? 'By one' : 'By two')
      refused(answers.find((a) => a.status === 409)!)
    }
  })

  // red on the base. The change is written but not yet committed when the save arrives, so a look without the lock sees the old row.
  it('a save that waits for the row judges the row it then gets', async () => {
    const id = await colleague('sales')
    const opened = await page(one, id)
    const answer = await whileHeld(payload, [`UPDATE users SET name = 'Committed meanwhile' WHERE id = $1`, id], () => save(one, opened, { name: 'On the old page' }))
    refused(answer)
    expect((await rowOf(id)).name).toBe('Committed meanwhile')
  })

  // green on the base. Own password or email: the server ends its transaction to check the present password, and with it
  // goes the lock. What a colleague changes in that moment must not be undone. Either answer is honest; the colleague's work stays.
  it.each([['the role', { role: 'editor' }], ['the name', { name: 'By a colleague' }]])('a colleague changes %s while the own present password is checked', async (_, change) => {
    const me = await staffBrowser(payload, 'admin')
    const opened = await page(me, me.id)
    const { salt } = await rowOf(me.id)
    const seen = during(salt, async () => ok(await two.send('PATCH', `/users/${me.id}`, change)))
    try {
      const answer = await save(me, opened, { password: NEW, currentPassword: PASSWORD })
      expect(seen.ran, 'or nothing is tested').toBe(true)
      expect([200, 409], JSON.stringify(answer.body)).toContain(answer.status)
    } finally {
      watchHash(undefined)
    }
    expect(await rowOf(me.id)).toMatchObject(change)
  })
})

const MARK = 'CANARY9d1c'
const HOSTILE: [string, unknown][] = [
  ['words', MARK],
  ['an empty text', ''],
  ['SQL', `${MARK}'; DROP TABLE users; --`],
  ['a script', `<img src=x onerror=alert('${MARK}')>`],
  ['broken JSON', `["${MARK}",`],
  ['an empty list as text', '[]'],
  ['a list of the wrong things', JSON.stringify([MARK, null, 7, {}])],
  ['the text null', 'null'],
  ['a number', 7],
  ['yes', true],
  ['no', false],
  ['a list', [MARK]],
  ['an object', { equals: MARK }],
  ['a prototype', JSON.parse(`{"__proto__":{"x":"${MARK}"},"toString":"${MARK}"}`)],
  ['a zero byte', `${MARK}\u0000`],
  ['100,000 letters', MARK.repeat(10_000)],
  ['10,000 brackets', '['.repeat(10_000)],
]
describe('a value that is broken or hostile', () => {
  // red on the base: 200, the value is not looked at. What must stay: it is kept nowhere.
  it.each(HOSTILE)('%s: refused in an ordinary way, nothing stored, returned or logged', async (_, value) => {
    const id = await colleague('sales')
    const [opened, before] = [await page(one, id), await rowOf(id)]
    const lines: string[] = []
    const spies = (['error', 'warn', 'info', 'debug'] as const).map((level) => vi.spyOn(payload.logger, level).mockImplementation(((...args: unknown[]) => void lines.push(inspect(args, { depth: 8 }))) as never))
    let answer
    try {
      answer = await save(one, opened, { name: 'Typed' }, value)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(JSON.stringify([answer.body, lines, await rowOf(id), await page(one, id)])).not.toContain(MARK)
    expect([400, 409], JSON.stringify(answer.body)).toContain(answer.status)
    expect(answer.body.errors[0].message).not.toBe('Something went wrong.')
    expect(await rowOf(id)).toEqual(before)
  })

  // green on the base. Whether null counts as missing is open; it must not break or be kept.
  it('null is an ordinary answer', async () => {
    const id = await colleague('sales')
    const answer = await save(one, await page(one, id), { name: 'Typed' }, null)
    expect([200, 400, 409]).toContain(answer.status)
    expect(JSON.stringify(answer.body)).not.toContain('openedVersion')
  })

  // green on the base
  it('the right value is not stored, returned or logged either; there is no column, and nobody can search by it', async () => {
    const id = await colleague('sales')
    const lines: string[] = []
    const opened = await page(one, id)
    const spies = (['error', 'warn', 'info', 'debug'] as const).map((level) => vi.spyOn(payload.logger, level).mockImplementation(((...args: unknown[]) => void lines.push(inspect(args, { depth: 8 }))) as never))
    let answer
    try {
      answer = ok(await save(one, opened, { name: 'Typed' }))
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(JSON.stringify([answer.body, lines, (await one.send('GET', `/users/${id}`)).body])).not.toMatch(/openedVersion|opened_version/)
    expect(await q(`SELECT table_name FROM information_schema.columns WHERE column_name = 'opened_version'`)).toEqual([])
    expect((await one.fetch('GET', '/users?where[openedVersion][exists]=true')).status).toBe(400)
  })
})

describe('who may not save', () => {
  // green on the base: today the value says nothing to anybody
  it('hears the same with a right value, an old one, a broken one and none, and changes nothing', async () => {
    const id = await colleague('sales')
    const old = await page(one, id)
    ok(await two.send('PATCH', `/users/${id}`, { name: 'Changed since' }))
    const [now, before] = [await page(one, id), await rowOf(id)]
    const half = new Browser()
    await half.login((await newStaff(payload, 'admin')).email)
    const gone = await staffBrowser(payload, 'admin')
    ok(await two.send('PATCH', `/users/${gone.id}`, { deactivatedAt: '2026-12-01T00:00:00.000Z' }))
    const people: [string, Browser][] = [
      ...(await Promise.all((['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const).map(async (role): Promise<[string, Browser]> => [role, await staffBrowser(payload, role)]))),
      ['an Admin without 2-step', half], ['an Admin who left', gone], ['a student', await studentBrowser(payload)], ['a company person', await studentBrowser(payload, { kind: 'company', dateOfBirth: null })], ['a visitor', new Browser()],
    ]
    for (const [who, browser] of people) {
      const answers = []
      for (const version of [NONE, versionOf(now), versionOf(old), '[', 'x']) answers.push(await save(browser, now, { name: 'By a stranger' }, version))
      expect(answers[0].status, who).toBeGreaterThanOrEqual(401)
      expect(answers[0].status, who).toBeLessThan(500)
      for (const answer of answers) expect(answer, who).toEqual(answers[0])
      // A person that is not there gives the same answer too.
      expect((await save(browser, { ...now, id: crypto.randomUUID() }, {}, versionOf(now))).status, who).toBe(answers[0].status)
    }
    expect(await rowOf(id)).toEqual(before)
  })

  // green on the base
  it('takes no lock and waits for none: the answer comes while the row is held', async () => {
    const id = await colleague('sales')
    const now = await page(one, id)
    const editor = await staffBrowser(payload, 'editor')
    const c = await payload.db.pool.connect()
    try {
      await c.query('BEGIN')
      await c.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [id])
      const answer = await Promise.race([save(editor, now, { name: 'x' }), new Promise<null>((done) => setTimeout(() => done(null), 5_000))])
      expect(answer?.status, 'an answer within 5 seconds').toBe(403)
    } finally {
      await c.query('ROLLBACK')
      c.release()
    }
  })

  // green on the base
  it('a person that is not there is 404 for an Admin, with the value or without', async () => {
    const now = { ...(await page(one, await colleague('sales'))), id: crypto.randomUUID() }
    expect([(await save(one, now, {})).status, (await save(one, now, {}, NONE)).status]).toEqual([404, 404])
    expect((await save(one, { ...now, id: 'not-an-id' }, {})).status).toBeLessThan(500)
  })
})
