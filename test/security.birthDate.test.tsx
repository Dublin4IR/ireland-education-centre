import type { Payload } from 'payload'
import { inspect } from 'node:util'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import spec from '../openapi.json'
import { deletePerson } from '../src/accounts/deletePerson'
import { fakeMail, waiting } from './accounts.helpers'
import { studentBrowser } from './accountPages.helpers'
import { ANSWERS, offering, staffBrowser } from './applications.helpers'
import { asUser, correct, corrections, dayOf, get, inLetters, pathOf, staffHtml } from './birthDate.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))
vi.mock('@payloadcms/ui', async () => (await import('./birthDate.helpers')).panel)

// Who may learn a student's date of birth, and who may change it (B3, B4, B7).
const [OLD, NEW] = ['1987-04-03', '1987-03-04']
const DATE = /1987|3 April|4 March/
const ROLES = ['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const
type Person = Awaited<ReturnType<typeof studentBrowser>> & { application: string }

let payload: Payload
let admin: Awaited<ReturnType<typeof staffBrowser>>
let staff: Record<(typeof ROLES)[number], typeof admin>
let half: Browser
let gone: Browser
let S: Person // the student with a sent application; each test may change nothing of S
let draft: Person
let company: Browser
let others: [string, Browser][] // everybody who may not

const student = async (send = true): Promise<Person> => {
  const s = await studentBrowser(payload, { dateOfBirth: `${OLD}T00:00:00.000Z` })
  const { id: application } = await s.post('/applications/start', { offering: await offering(payload) })
  if (send) {
    await s.post(`/applications/${application}/answers`, { answers: ANSWERS })
    await s.post(`/applications/${application}/send`, {})
  }
  return Object.assign(s, { application })
}
const untouched = async (s = S) => {
  expect(await dayOf(payload, s.id)).toBe(OLD)
  expect(await corrections(payload, s.application)).toEqual([])
}

beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  payload = await payloadInstance()
  fakeMail(payload)
  payload.logger.level = 'silent'
  admin = await staffBrowser(payload, 'admin')
  staff = Object.fromEntries(await Promise.all(ROLES.map(async (role) => [role, await staffBrowser(payload, role)]))) as typeof staff
  half = new Browser()
  expect((await half.login((await newStaff(payload, 'admin')).email)).status).toBe(200)
  const off = await staffBrowser(payload, 'admin')
  expect((await admin.send('PATCH', `/users/${off.id}`, { deactivatedAt: new Date().toISOString() })).status).toBe(200)
  gone = off
  S = await student()
  draft = await student(false)
  company = await studentBrowser(payload, { kind: 'company', dateOfBirth: null })
  others = [
    ...Object.entries(staff), ['an Admin without 2-step', half], ['a deactivated Admin', gone], ['the student', S], ['another student', draft], ['a company person', company], ['a visitor', new Browser()],
  ]
}, 120_000)
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => void (waiting.length = 0))
afterEach(() => vi.restoreAllMocks())

describe('who may correct it', () => {
  it('nobody but an Admin with 2-step, and the answer tells nothing about what exists', async () => {
    for (const [who, browser] of others) {
      const answers = [
        await correct(browser, S.application, OLD, NEW),
        await correct(browser, S.application, '1987-04-04', NEW),
        await correct(browser, S.application, OLD, OLD),
        await correct(browser, S.application, OLD, '2015-01-01'),
        await correct(browser, draft.application, OLD, NEW),
        await correct(browser, crypto.randomUUID(), OLD, NEW),
        await correct(browser, 'x', ['x'], { a: 1 }),
      ]
      expect([who, [401, 403].includes(answers[0].status) ? 'refused' : answers[0].status]).toEqual([who, 'refused'])
      for (const answer of answers) expect(answer, who).toEqual(answers[0])
    }
    await untouched()
    await untouched(draft)
  })

  it('an Admin whose request comes from another site, or is no JSON, or uses another method', async () => {
    const body = JSON.stringify({ dateOfBirth: NEW, was: OLD })
    for (const origin of ['https://evil.test.invalid', 'null', 'http://localhost:3000.evil.test.invalid']) {
      expect([401, 403], origin).toContain((await admin.fetch('POST', pathOf(S.application), body, { origin })).status)
    }
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
      expect((await admin.fetch('POST', pathOf(S.application), body, { 'content-type': type })).status, type).toBe(415)
    }
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      expect((await admin.fetch(method, pathOf(S.application), method === 'GET' ? undefined : body)).status, method).toBeGreaterThanOrEqual(400)
    }
    await untouched()
  })

  it('odd bodies and ids from an Admin: a plain refusal, nothing written', async () => {
    const send = (body: string, id = S.application) => admin.fetch('POST', pathOf(id), body)
    const odd: unknown[] = [null, undefined, '', 5, 0, true, [], [NEW], { equals: NEW }, { $gt: '' }, `${NEW}T00:00:00.000Z`, `${NEW}\u0000`, ` ${NEW}`, 'x'.repeat(200_000), `${NEW}'; DROP TABLE accounts; --`, '１９８７-03-04']
    for (const value of odd) {
      const label = String(JSON.stringify(value)).slice(0, 40)
      expect([label, (await send(JSON.stringify({ dateOfBirth: value, was: OLD }))).status]).toEqual([label, 400])
      expect([400, 409], `was: ${label}`).toContain((await send(JSON.stringify({ dateOfBirth: NEW, was: value }))).status)
    }
    for (const body of ['', '{', '[]', 'null', '"x"', '{}', `{"__proto__":{"dateOfBirth":"${NEW}","was":"${OLD}"}}`, `{"constructor":{"prototype":{"dateOfBirth":"${NEW}"}}}`]) {
      expect([body, (await send(body)).status]).toEqual([body, 400])
    }
    expect(({} as Record<string, unknown>).dateOfBirth).toBeUndefined()
    const good = JSON.stringify({ dateOfBirth: NEW, was: OLD })
    for (const id of ['1', "1' OR '1'='1", '%00', S.id, `${S.application}x`]) expect([400, 404], id).toContain((await send(good, encodeURIComponent(id))).status)
    await untouched()
  })

  it('what else the body holds is ignored: whose date, who did it, the note and the status', async () => {
    const s = await student()
    const more = { student: S.id, account: S.id, id: S.application, user: staff.adviser.id, byUser: staff.adviser.id, note: 'x', status: 'offer', kind: 'company', email: 'x@test.invalid' }
    expect((await admin.send('POST', pathOf(s.application), { dateOfBirth: NEW, was: OLD, ...more })).status).toBe(200)
    expect(await dayOf(payload, s.id)).toBe(NEW)
    expect(await corrections(payload, s.application)).toEqual([{ from_status: 'sent_to_iec', to_status: 'sent_to_iec', by_user_id: admin.id, by_account_id: null, note: 'Date of birth corrected' }])
    await untouched()
  })
})

describe('no other way to write it (B7)', () => {
  it('accounts and applications take it from no role: one, many, GraphQL', async () => {
    const iso = `${NEW}T00:00:00.000Z`
    for (const [who, browser] of [['an Admin', admin] as const, ...others]) {
      await browser.send('PATCH', `/accounts/${S.id}`, { dateOfBirth: iso })
      await browser.send('PATCH', `/accounts?where[id][equals]=${S.id}`, { dateOfBirth: iso })
      await browser.send('POST', '/accounts', { kind: 'student', name: 'x', email: 'x@test.invalid', password: 'not-a-real-password-1', dateOfBirth: iso })
      await browser.graphql(`mutation { updateAccount(id: "${S.id}", data: { dateOfBirth: "${iso}" }) { id } }`)
      for (const data of [{ dateOfBirth: iso }, { birthDate: iso }, { student: { id: S.id, dateOfBirth: iso } }, { statusNote: 'x', dateOfBirth: iso }]) await browser.send('PATCH', `/applications/${S.application}`, data)
      expect([who, await dayOf(payload, S.id)]).toEqual([who, OLD])
    }
    expect((await payload.db.pool.query(`SELECT 1 FROM accounts WHERE email = 'x@test.invalid'`)).rowCount).toBe(0)
  })

  it('no API can write the row of a correction either', async () => {
    for (const [, browser] of [['an Admin', admin] as const, ...others]) {
      const row = { application: S.application, fromStatus: 'offer', toStatus: 'offer', note: 'Date of birth corrected' }
      expect((await browser.send('POST', '/application-events', row)).status).toBeGreaterThanOrEqual(400)
    }
    await untouched()
  })
})

describe('no API gives it to anybody new (B3)', () => {
  const read = (id: string) => [
    `/applications/${id}`, `/applications/${id}?depth=5`, `/applications?where[id][equals]=${id}&depth=5`, `/applications/${id}?select[student]=true&depth=5`, `/applications/${id}?select[dateOfBirth]=true`,
    `/applications/${id}?select[birthDate]=true`, `/applications/${id}?populate[accounts][dateOfBirth]=true&depth=5`, `/applications/${id}?showHiddenFields=true&depth=5`, `/applications/${id}?joins[history][limit]=5&depth=5`,
    `/application-events?where[application][equals]=${id}&depth=5`, '/messages?depth=5', '/student-documents?depth=5', '/consultation-slots?depth=5', `/accounts/${S.id}`, `/accounts?where[id][equals]=${S.id}`,
  ]
  it('no role but an Admin reads it, with any address', async () => {
    await S.post('/messages/send', { body: 'Hello' })
    for (const [who, browser] of others) {
      if (browser === S || browser === draft) continue // their own date is theirs
      for (const path of read(S.application)) expect((await get(browser, path)).text, `${who} ${path}`).not.toMatch(DATE)
    }
    for (const path of read(S.application)) expect((await get(draft, path)).text, path).not.toContain(S.id)
    // The application itself never holds it, for an Admin and the student neither: a copy would go stale.
    for (const browser of [admin, S]) for (const path of read(S.application).slice(0, 3)) expect((await get(browser, path)).text, path).not.toMatch(DATE)
  })

  it('an Adviser cannot guess it by a filter or a sort: right and wrong get the same answer', async () => {
    const ways = (day: string) => [
      ...['equals', 'greater_than_equal', 'less_than', 'in', 'not_equals', 'exists'].map((how) => `/applications?where[id][equals]=${S.application}&where[student.dateOfBirth][${how}]=${how === 'exists' ? day === OLD : day}`),
      `/applications?where[or][0][student.dateOfBirth][equals]=${day}`, `/applications?where[id][equals]=${S.application}&where[dateOfBirth][equals]=${day}`, `/applications/count?where[student.dateOfBirth][equals]=${day}`,
      `/application-events?where[byAccount.dateOfBirth][equals]=${day}`, `/messages?where[student.dateOfBirth][equals]=${day}`, `/student-documents?where[student.dateOfBirth][equals]=${day}`,
      `/consultation-slots?where[bookedBy.dateOfBirth][equals]=${day}`, `/applications/${S.application}?joins[history][where][byAccount.dateOfBirth][equals]=${day}`, `/accounts?where[dateOfBirth][equals]=${day}`,
    ]
    const wrong = ways('1950-01-01')
    for (const [i, path] of ways(OLD).entries()) {
      const answer = await get(staff.adviser, path)
      expect(answer, path).toEqual(await get(staff.adviser, wrong[i]))
      expect(answer.status, path).toBeGreaterThanOrEqual(400)
    }
    expect((await get(staff.adviser, '/applications?sort=id,student.dateOfBirth')).status).toBe(400)
    for (const by of ['student.dateOfBirth', '-student.dateOfBirth']) {
      expect((await get(staff.adviser, `/applications?sort=${by}`)).status, by).toBe(400)
      expect((await get(staff.adviser, `/applications/${S.application}?joins[history][sort]=${by.replace('student', 'byAccount')}`)).status, by).toBe(400)
    }
    // A name that is no field sorts nothing, up or down.
    expect(await get(staff.adviser, '/applications?sort=dateOfBirth')).toEqual(await get(staff.adviser, '/applications?sort=-dateOfBirth'))
  })

  it('GraphQL: an application has no such field, and an Adviser gets nothing through the student', async () => {
    const { data } = await admin.graphql('{ __type(name: "Application") { fields { name } } }')
    const names = (data!.__type as { fields: { name: string }[] }).fields.map((f) => f.name)
    expect(names).toContain('studentName')
    expect(names.filter((name) => /birth|age|dob/i.test(name))).toEqual([])
    const query = `{ Application(id: "${S.application}") { studentName student { id dateOfBirth } } Accounts { docs { dateOfBirth } } }`
    for (const [who, browser] of others.filter(([, b]) => b !== S && b !== draft)) expect(JSON.stringify(await browser.graphql(query)), who).not.toMatch(DATE)
    expect(JSON.stringify(await admin.graphql(query)), 'an Admin does, as before, so the query is a real one').toMatch(DATE)
  })
})

describe('what the page of the application draws (B3)', () => {
  it('nothing for any other role, without 2-step, for a deactivated person, or for nobody', async () => {
    for (const role of ROLES.filter((r) => r !== 'adviser')) expect(await staffHtml(payload, await asUser(payload, staff[role].id), S.application), role).not.toMatch(DATE)
    for (const id of [admin.id, staff.adviser.id]) {
      const user = await asUser(payload, id)
      expect(await staffHtml(payload, user, S.application), 'or nothing is tested here').toContain(inLetters(OLD))
      expect(await staffHtml(payload, { ...user, _strategy: 'local-jwt' }, S.application)).not.toMatch(DATE)
      expect(await staffHtml(payload, { ...user, deactivatedAt: new Date().toISOString() }, S.application)).not.toMatch(DATE)
    }
    expect(await staffHtml(payload, null, S.application)).not.toMatch(DATE)
    expect(await staffHtml(payload, { id: S.id, collection: 'accounts', kind: 'student' }, S.application)).not.toMatch(DATE)
  })

  // Payload draws the page again with what the browser sends (`buildFormState`), so the values in `data` prove nothing.
  it('nothing for an application that was not sent or whose account is gone, whatever the browser says', async () => {
    const deleted = await student()
    await deletePerson(payload, deleted.id)
    for (const id of [admin.id, staff.adviser.id]) {
      const user = await asUser(payload, id)
      for (const one of [draft, deleted]) {
        expect(await staffHtml(payload, user, one.application)).not.toMatch(/1987|passport/)
        for (const lie of [{ id: one.application, student: S.id }, { id: S.application, student: one.id }, { student: one.id }]) {
          const data = { ...lie, status: 'offer', submittedAt: '2026-01-01T00:00:00.000Z', dateOfBirth: OLD }
          expect(await staffHtml(payload, user, one.application, data), JSON.stringify(lie)).not.toMatch(DATE)
        }
      }
      for (const odd of ['x', '', crypto.randomUUID(), "1' OR '1'='1"]) expect(await staffHtml(payload, user, odd, { id: odd, student: S.id, submittedAt: '2026-01-01T00:00:00.000Z' }), odd).not.toMatch(DATE)
    }
  })
})

it('nothing about the date is written in a log, whatever the answer was', async () => {
  const s = await student()
  const lines: unknown[] = []
  for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) vi.spyOn(payload.logger, level).mockImplementation(((...args: unknown[]) => void lines.push(args)) as never)
  for (const level of ['log', 'debug', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args))
  const answers = []
  for (const [was, day] of [[NEW, '1987-05-05'], [OLD, OLD], [OLD, '1987-02-31'], [OLD, '2015-03-04'], [OLD, NEW]]) answers.push((await correct(admin, s.application, was, day)).status)
  await staffHtml(payload, await asUser(payload, staff.adviser.id), s.application)
  expect(answers).toEqual([409, expect.any(Number), 400, 400, 200])
  expect(inspect(lines, { depth: 12, maxStringLength: null, maxArrayLength: null })).not.toMatch(/1987-|2015-03|April 1987|March 1987/)
})

it('openapi.json describes the endpoint: both dates are needed, for an Admin with 2-step', () => {
  const operation = (spec.paths as Record<string, { post?: Record<string, unknown> }>)['/applications/{id}/birth-date']?.post
  expect(operation, 'POST /applications/{id}/birth-date').toBeDefined()
  expect(operation).toMatchObject({ security: [{ login: [], twoStep: [] }], requestBody: { required: true, content: { 'application/json': { schema: { required: expect.arrayContaining(['dateOfBirth', 'was']) } } } } })
  expect(Object.keys(operation!.responses as object)).toEqual(expect.arrayContaining(['200', '400', '401', '403', '404', '409', '415']))
})
