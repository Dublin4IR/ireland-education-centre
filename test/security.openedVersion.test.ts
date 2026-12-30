import { inspect } from 'node:util'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { staffBrowser } from './applications.helpers'
import { q } from './companies.helpers'
import { makeRow, uid } from './facts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { bodyFor, newRow, openPage, saveOn, type Place } from './openedVersion.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// `openedVersion` (F3) comes from the browser, so it may be anything. It is only compared: never stored, returned or logged,
// and it opens nothing to anybody.
let payload: Payload
let boss: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  boss = await staffBrowser(payload, 'admin')
})
afterAll(async () => {
  await q(payload, 'DELETE FROM retention_settings') // a period left here changes what the jobs of later files delete
  await payload.destroy()
})

const MARK = 'CANARY7f3a'
const HOSTILE: [string, unknown][] = [
  ['words', MARK],
  ['an empty text', ''],
  ['SQL', `${MARK}'; DROP TABLE partners; --`],
  ['a script', `<img src=x onerror=alert('${MARK}')>`],
  ['a number', 7],
  ['a huge number', 1e308],
  ['yes', true],
  ['no', false],
  ['a list', [MARK]],
  ['an object', { equals: MARK }],
  ['a prototype', JSON.parse(`{"__proto__":{"x":"${MARK}"},"toString":"${MARK}"}`)],
  ['a zero byte', `${MARK}\u0000`],
  ['100,000 letters', MARK.repeat(10_000)],
  ['a day that is none', '2026-02-31T99:99:99.999Z'],
  ['a far year', '+275760-09-13T00:00:00.000Z'],
  ['a time to come', '2999-01-01T00:00:00.000Z'],
  ['the start of time', '1970-01-01T00:00:00.000Z'],
  ['"none" on a row that was saved', 'none'],
]

describe.each(['partners', 'media', 'quote-requests', 'companies'] as const)('%s', (slug) => {
  it.each(HOSTILE)('%s is refused in an ordinary way, and kept nowhere', async (_name, value) => {
    const place = await newRow(payload, slug)
    const lines: string[] = []
    const { logger } = payload
    const spies = (['error', 'warn', 'info', 'debug'] as const).map((level) => vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => void lines.push(inspect(args, { depth: 8 }))) as never))
    try {
      for (const status of ['published', 'draft'] as const) {
        const res = await saveOn(boss, place, 'mine', value, status)
        expect([400, 409], `${res.status} ${JSON.stringify(res.body)}`).toContain(res.status)
        expect(res.body.errors[0].message).not.toBe('Something went wrong.')
        expect(JSON.stringify(res.body)).not.toContain(MARK)
      }
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(lines.join('\n')).not.toContain(MARK)
    const now = (await boss.send('GET', `${place.path}?draft=true&depth=0`)).body
    expect(now[place.field]).not.toBe(bodyFor(place, 'mine')[place.field])
  })
})

it.each(['site-settings', 'retention-settings'])('%s: made-up values are refused in an ordinary way', async (slug) => {
  const place: Place = { path: `/globals/${slug}`, table: '', field: '', id: null }
  const body = slug === 'site-settings' ? { companyName: 'mine' } : { signinLogMonths: 99 }
  expect((await boss.send('POST', place.path, {})).status).toBe(200) // so that it has been saved once
  const before = await openPage(boss, place)
  for (const [name, value] of HOSTILE) {
    const res = await boss.send('POST', place.path, { ...body, openedVersion: value })
    expect([400, 409], `${name}: ${res.status}`).toContain(res.status)
    expect(JSON.stringify(res.body)).not.toContain(MARK)
  }
  expect(await openPage(boss, place)).toBe(before)
})

it('a value that was right is not stored, not returned and not in a version; there is no column for it', async () => {
  for (const slug of ['partners', 'media', 'quote-requests', 'companies'] as const) {
    const place = await newRow(payload, slug)
    const res = await saveOn(boss, place, 'mine', await openPage(boss, place))
    expect(res.status).toBe(200)
    const answers = [res.body.doc, (await boss.send('GET', `${place.path}?depth=0`)).body, (await boss.send('GET', `/${slug}?where[id][equals]=${place.id}&depth=0`)).body.docs[0]]
    if (slug === 'partners') answers.push(...(await boss.send('GET', `/partners/versions?where[parent][equals]=${place.id}&depth=0`)).body.docs.map((d: { version: object }) => d.version))
    for (const doc of answers) expect(doc.openedVersion ?? null, slug).toBeNull()
  }
  expect(await q(payload, `SELECT table_name, column_name FROM information_schema.columns WHERE column_name LIKE '%opened_version%'`)).toEqual([])
})

it('making a new row with it stores nothing of it', async () => {
  for (const openedVersion of [MARK, { a: MARK }, 'none']) {
    const res = await boss.send('POST', '/partners?depth=0', { ...(await makeRow(payload, 'partners')), _status: 'published', openedVersion })
    expect([201, 400, 409], JSON.stringify(res.body)).toContain(res.status)
    expect(JSON.stringify(res.body)).not.toContain(MARK)
  }
  expect(await q(payload, 'SELECT 1 FROM partners p WHERE p::text LIKE $1 UNION ALL SELECT 1 FROM _partners_v v WHERE v::text LIKE $1', [`%${MARK}%`])).toEqual([])
})

it('it cannot be searched or sorted by, and it hides nothing in "Edit many"', async () => {
  const place = await newRow(payload, 'partners')
  const filtered = await new Browser().send('GET', `/partners?where[openedVersion][equals]=${MARK}`)
  expect([200, 400]).toContain(filtered.status)
  expect(filtered.body.docs ?? []).toEqual([])
  const many = await boss.send('PATCH', `/partners?where[id][equals]=${place.id}&depth=0`, { sourceUrl: 'https://many.test.invalid', openedVersion: MARK })
  expect(many.status, JSON.stringify(many.body)).toBeLessThan(500)
  expect(JSON.stringify(many.body)).not.toContain(MARK)
})

// The right is asked first: whoever may not save learns nothing from the value, not even whether the row was changed or exists.
it('who may not save gets the same answer with a right value, an old one, a made-up one and none', async () => {
  const half = new Browser()
  await half.login((await newStaff(payload, 'admin')).email) // the password only, no 2-step
  const who: [string, Browser, string[]][] = [
    ['nobody', new Browser(), []],
    ['an Admin without 2-step', half, []],
    ['an Adviser', await staffBrowser(payload, 'adviser'), []],
    ['a Builder', await staffBrowser(payload, 'builder'), []],
    ['an Editor', await staffBrowser(payload, 'editor'), ['partners', 'media']],
    ['Sales', await staffBrowser(payload, 'sales'), ['quote-requests', 'companies']],
  ]
  const student = await signedIn(payload)
  const asStudent = new Browser()
  for (const pair of student.cookie.split('; ')) asStudent.jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1))
  who.push(['a student', asStudent, []])
  for (const slug of ['partners', 'media', 'quote-requests', 'companies'] as const) {
    const place = await newRow(payload, slug)
    const opened = await openPage(boss, place)
    for (const [name, browser, may] of who) {
      if (may.includes(slug)) continue
      const plain = await saveOn(browser, place, 'mine')
      expect(plain.status, `${name} on ${slug}`).toBe(403)
      for (const value of [opened, '1970-01-01T00:00:00.000Z', MARK, 'none']) expect(await saveOn(browser, place, 'mine', value), `${name} on ${slug} with ${value}`).toEqual(plain)
      expect(await saveOn(browser, { ...place, path: `/${slug}/${uid()}` }, 'mine', opened), `${name} on a ${slug} row that is not there`).toEqual(plain)
    }
    expect(await openPage(boss, place), 'nothing was saved').toBe(opened)
  }
  for (const slug of ['site-settings', 'retention-settings'])
    for (const [name, browser] of who) {
      const plain = await browser.send('POST', `/globals/${slug}`, {})
      expect(plain.status, `${name} on ${slug}`).toBe(403)
      for (const openedVersion of ['none', MARK, new Date().toISOString()]) expect(await browser.send('POST', `/globals/${slug}`, { openedVersion }), `${name} on ${slug}`).toEqual(plain)
    }
})

it('an Editor and Sales are held to it like an Admin, each on their own rows', async () => {
  for (const [role, slug] of [['editor', 'partners'], ['editor', 'media'], ['sales', 'quote-requests'], ['sales', 'companies']] as const) {
    const who = await staffBrowser(payload, role)
    const place = await newRow(payload, slug)
    const opened = await openPage(who, place)
    expect((await saveOn(boss, place, 'theirs', opened)).status).toBe(200)
    expect((await saveOn(who, place, 'mine', opened)).status, `${role} on ${slug}`).toBe(409)
    expect((await saveOn(who, place, 'mine', await openPage(who, place))).status, `${role} on ${slug}`).toBe(200)
  }
})
