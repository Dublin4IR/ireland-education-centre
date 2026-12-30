import type { Payload } from 'payload'
import { inspect } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { deletePerson } from '../src/accounts/deletePerson'
import { studentBrowser } from './accountPages.helpers'
import { fakeMail, waiting } from './accounts.helpers'
import { ANSWERS, offering, staffBrowser } from './applications.helpers'
import { asUser, get, inLetters, staffHtml, staffView } from './birthDate.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { watch } from './route.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))
vi.mock('@payloadcms/ui', async () => (await import('./birthDate.helpers')).panel)

// A7: why there is no birth date yet. Each test says what it was on the base (6908bca).
// Assumed: the sentence stands in the staff view of the date, a field of the application with a component of ours, as today.
// An Admin may read the account of a student (/api/accounts) with the date in it, as before: that is another page.

const SENTENCE = 'The date of birth shows here once the student has sent the application.'
const BORN = '1979-10-23' // of this file only: the lists below hold the people of other files too, and an Admin may read their dates
// Not the digits alone: the random id of a row can hold them.
const DATE = /(?<![\w-])1979\b|23 October|23 Oct\b|23[-/]10[-/](19)?79/
type Person = Awaited<ReturnType<typeof studentBrowser>> & { application: string }

let payload: Payload
let admin: Awaited<ReturnType<typeof staffBrowser>>
let adviser: typeof admin
let S: Person // has not sent
beforeAll(async () => {
  payload = await payloadInstance()
  fakeMail(payload)
  payload.logger.level = 'silent'
  admin = await staffBrowser(payload, 'admin')
  adviser = await staffBrowser(payload, 'adviser')
  S = await student()
}, 120_000)
afterAll(() => payload.destroy())

const student = async (): Promise<Person> => {
  const s = await studentBrowser(payload, { dateOfBirth: `${BORN}T00:00:00.000Z` })
  const { id: application } = await s.post('/applications/start', { offering: await offering(payload) })
  await s.post(`/applications/${application}/answers`, { answers: ANSWERS })
  return Object.assign(s, { application })
}
// Everything the browser would get for this part: the drawn words, and the props of the parts that run there.
const everything = async (user: object | null, id: string, data?: object) => (await staffHtml(payload, user, id, data)) + inspect(await staffView(payload, user, id, data), { depth: 12, maxStringLength: null, maxArrayLength: null })

describe('before sending', () => {
  // red on the base: nothing is said
  it('an Adviser and an Admin read why, and the date is nowhere in what the page gets', async () => {
    for (const { id } of [adviser, admin]) {
      const user = await asUser(payload, id)
      expect(await staffHtml(payload, user, S.application)).toContain(SENTENCE)
      expect(await everything(user, S.application)).not.toMatch(DATE)
    }
  })

  // red on the base (the sentence). The browser sends `data` when Payload draws the form again.
  it('whatever the browser says about the row, the server looks itself', async () => {
    const user = await asUser(payload, adviser.id)
    for (const lie of [{ submittedAt: '2026-01-01T00:00:00.000Z' }, { status: 'offer', submittedAt: '2026-01-01T00:00:00.000Z', student: S.id }, { id: crypto.randomUUID() }, {}]) {
      const all = await everything(user, S.application, lie)
      expect(all).not.toMatch(DATE)
      expect(all, JSON.stringify(lie)).toContain(SENTENCE)
    }
  })

  // green on the base
  it('the date does not even leave the database for that page', async () => {
    const rows: unknown[] = []
    const { queries } = await watch(payload, async () => staffView(payload, await asUser(payload, adviser.id), S.application))
    for (const { text, values } of queries.filter((one) => /^\s*(select|with)/i.test(one.text))) rows.push((await payload.db.pool.query(text, values)).rows)
    expect(rows.length).toBeGreaterThan(0)
    expect(JSON.stringify(rows)).not.toMatch(DATE)
  })

  // green on the base
  it('no answer for staff has it: one, the list, select, depth, versions, history, the parts beside it, GraphQL', async () => {
    const { application: id } = S
    const paths = [
      `/applications/${id}`, `/applications/${id}?depth=0`, `/applications/${id}?depth=5`, `/applications/${id}?draft=true&depth=5`, `/applications?where[id][equals]=${id}&depth=5`, '/applications?limit=0&depth=5', '/applications?pagination=false&sort=-createdAt',
      `/applications/${id}?select[student]=true&depth=5`, `/applications/${id}?select[dateOfBirth]=true`, `/applications/${id}?select[birthDate]=true`, `/applications/${id}?select[student][dateOfBirth]=true&depth=5`,
      `/applications/${id}?populate[accounts][dateOfBirth]=true&depth=5`, `/applications/${id}?showHiddenFields=true&depth=5`, `/applications/${id}?joins[history][limit]=50&depth=5`,
      '/applications/versions?depth=5&limit=0', `/applications/versions/${id}?depth=5`, `/application-events?where[application][equals]=${id}&depth=5`, '/student-documents?depth=5&limit=0', '/messages?depth=5&limit=0',
      '/consultation-slots?depth=5&limit=0', '/applications/export', '/applications/export?format=csv', '/exports?depth=5', '/applications/statuses',
    ]
    for (const [who, browser] of [['an Adviser', adviser], ['an Admin', admin]] as const) for (const path of paths) expect((await get(browser, path)).text, `${who} ${path}`).not.toMatch(DATE)
    for (const path of [`/accounts/${S.id}`, `/accounts?where[id][equals]=${S.id}&depth=5`]) expect((await get(adviser, path)).text, path).not.toMatch(DATE)
    const query = `{ Application(id: "${id}") { studentName student { id dateOfBirth } } Applications(limit: 0) { docs { id student { dateOfBirth } } } }`
    expect(JSON.stringify(await adviser.graphql(query))).not.toMatch(DATE)
  })

  // green on the base
  it('an Adviser cannot find it out by asking: right and wrong get the same answer', async () => {
    for (const path of [(d: string) => `/applications?where[student.dateOfBirth][equals]=${d}`, (d: string) => `/applications?where[id][equals]=${S.application}&where[student.dateOfBirth][less_than]=${d}`, (d: string) => `/applications/count?where[birthDate][equals]=${d}`])
      expect(await get(adviser, path(BORN))).toEqual(await get(adviser, path('1950-01-01')))
  })

  // green on the base
  it('for every other role, without 2-step, for a student and for nobody there is no date either', async () => {
    const { id } = await newStaff(payload, 'admin')
    const people: (object | null)[] = [null, { id: S.id, collection: 'accounts', kind: 'student' }, await asUser(payload, id as string, false), { ...(await asUser(payload, adviser.id)), deactivatedAt: '2026-12-01T00:00:00.000Z' }]
    for (const role of ['editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const) people.push(await asUser(payload, (await newStaff(payload, role)).id as string))
    for (const user of people) expect(await everything(user, S.application)).not.toMatch(DATE)
    for (const wrong of ['x', '', crypto.randomUUID(), `' OR 1=1 --`]) expect(await everything(await asUser(payload, adviser.id), wrong, { id: S.application })).not.toMatch(DATE)
  })
})

describe('after sending', () => {
  // green on the base
  it('the date stands there and the sentence is gone; after the account is deleted neither stands there', async () => {
    const s = await student()
    await s.post(`/applications/${s.application}/send`, {})
    const user = await asUser(payload, adviser.id)
    const html = await staffHtml(payload, user, s.application)
    expect(html).toContain(inLetters(BORN))
    expect(html).not.toContain(SENTENCE)
    await deletePerson(payload, s.id)
    const after = await staffHtml(payload, user, s.application)
    expect(after).not.toMatch(DATE)
    expect(after, 'nothing will ever show there').not.toContain(SENTENCE)
  })
})

// green on the base
it('a visitor gets nothing of an application', async () => {
  expect((await get(new Browser(), `/applications/${S.application}?depth=5`)).status).toBeGreaterThanOrEqual(401)
})
