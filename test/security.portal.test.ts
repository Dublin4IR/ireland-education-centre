import { GRAPHQL_POST } from '@payloadcms/next/routes'
import type { Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import config from '@payload-config'
import { signedIn } from './accountItems.helpers'
import { api, PASSWORD, waiting } from './accounts.helpers'
import { newStaff, payloadInstance, staff } from './helpers'
import { Browser } from './http'
import { newSlot, staffMember } from './portal.helpers'
// After the helpers: they load the app's config, which the mock of next/headers below needs first.
import { ConsultationsView } from '../src/components/ConsultationsView'
import { MessagesView } from '../src/components/MessagesView'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

// Consultations and messages, tried over HTTP as every role.
let payload: Payload
const LINK = 'https://meet.google.com/zzz-only-these'
const TEXT = 'ONLY-FOR-ADVISERS'
type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: unknown }>
const people: Record<string, Call> = {}
let student: Awaited<ReturnType<typeof signedIn>> // booked the slot and wrote the message
let owner: Awaited<ReturnType<typeof staffMember>> // the slot's Adviser
let slot: string
let message: string

beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  const account = async (more = {}) => {
    const s = await signedIn(payload, more)
    const call: Call = async (method, path, body) => {
      const { status, json } = await api(method, path, body, { cookie: s.cookie })
      return { status, body: json }
    }
    return { s, call }
  }
  const booked = await account()
  student = booked.s
  people.student = booked.call
  people['other student'] = (await account()).call
  people.company = (await account({ kind: 'company' })).call
  people.visitor = (...a) => new Browser().send(...a)
  owner = await staffMember(payload, 'adviser')
  people['own adviser'] = (...a) => owner.browser.send(...a)
  for (const role of ['adviser', 'admin', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const) {
    const { browser } = await staffMember(payload, role)
    people[role] = (...a) => browser.send(...a)
  }
  // Right password, no 2-step code.
  for (const role of ['adviser', 'admin'] as const) {
    const browser = new Browser()
    await browser.login((await newStaff(payload, role)).email, PASSWORD)
    people[`${role} without 2-step`] = (...a) => browser.send(...a)
  }
  const gone = await staffMember(payload, 'adviser')
  const boss = await staffMember(payload, 'admin')
  expect((await boss.browser.send('PATCH', `/users/${gone.id}`, { deactivatedAt: '2001-01-01T00:00:00.000Z' })).status).toBe(200)
  people['adviser who left'] = (...a) => gone.browser.send(...a)

  slot = await newSlot(payload, owner.id, undefined, student.id, LINK)
  expect((await student.post('/messages/send', { body: TEXT })).status).toBe(200)
  message = (await api('GET', '/messages/mine', undefined, { cookie: student.cookie })).json.messages[0].id
})
afterAll(() => payload.destroy())

const STUDENTS = ['student', 'other student']
const ADVISERS = ['own adviser', 'adviser', 'admin']
const row = async (table: string, id: string) => JSON.stringify((await payload.db.pool.query(`SELECT * FROM ${table} WHERE id = $1`, [id])).rows)

describe('every role on every endpoint', () => {
  const none = crypto.randomUUID()
  // Bodies that change nothing for those who are let in: an id that does not exist, or a block in the past.
  const ENDPOINTS: [string, string, unknown, string[]][] = [
    ['GET', '/consultation-slots/free', undefined, STUDENTS],
    ['GET', '/consultation-slots/mine', undefined, STUDENTS],
    ['POST', '/consultation-slots/book', { slot: none }, STUDENTS],
    ['POST', '/consultation-slots/cancel', { slot: none }, STUDENTS],
    ['POST', '/consultation-slots/open', { date: '2020-01-06', start: '10:00', end: '11:00', meetLink: LINK }, ADVISERS],
    ['POST', '/consultation-slots/withdraw', { slot: none }, ADVISERS],
    ['POST', '/consultation-slots/reassign', { slot: none, adviser: none }, ['admin']],
    ['POST', '/consultation-slots/book-for', { slot: none, email: 'nobody@test.invalid' }, ADVISERS],
    ['POST', '/consultation-slots/cancel-for', { slot: none, student: none }, ADVISERS],
    ['GET', '/messages/mine', undefined, STUDENTS],
    ['POST', '/messages/send', { body: 'hello' }, STUDENTS],
    ['POST', '/messages/read', { upTo: none }, [...STUDENTS, ...ADVISERS]],
    ['POST', '/messages/reply', { student: none, body: 'hello' }, ADVISERS],
  ]
  it.each(ENDPOINTS)('%s %s', async (method, path, body, allowed) => {
    for (const [name, call] of Object.entries(people)) {
      const { status } = await call(method, path, body)
      if (allowed.includes(name)) expect([200, 400, 404, 409], name).toContain(status)
      else expect([401, 403], name).toContain(status)
    }
  })
})

it('giving a time away and reusing a link: nobody but an Admin changes somebody else\'s time, and hostile links change nothing', async () => {
  const s = await signedIn(payload)
  const [mine, used] = [`https://meet.google.com/mine-${crypto.randomUUID()}`, `https://meet.google.com/used-${crypto.randomUUID()}`]
  const theirs = await newSlot(payload, owner.id, `now() + interval '6 days'`, s.id, mine)
  const gone = await newSlot(payload, owner.id, `now() + interval '7 days'`, s.id, used)
  await payload.db.pool.query('UPDATE consultation_slots SET cancelled_at = now() WHERE id = $1', [gone])
  const target = await newStaff(payload, 'adviser')
  const before = await row('consultation_slots', theirs)
  const HOSTILE = [`${used}'--`, "https://meet.google.com/x' OR '1'='1", 'https://meet.google.com/%', 'https://meet.google.com@evil.test.invalid/abc', `${used}\u0000`, { equals: used }, [used], 5, true]
  for (const [name, call] of Object.entries(people)) {
    const give = (meetLink: unknown) => call('POST', '/consultation-slots/reassign', { slot: theirs, adviser: target.id, meetLink })
    const open = (meetLink: unknown) => call('POST', '/consultation-slots/open', { date: '2036-05-05', start: '10:00', end: '10:30', meetLink })
    if (name !== 'admin') expect([401, 403], name).toContain((await give('https://meet.google.com/fresh-link-abc')).status)
    if (name === 'admin') for (const link of [...HOSTILE, used, mine]) expect((await give(link)).status, JSON.stringify(link)).toBe(400)
    if (ADVISERS.includes(name)) for (const link of [...HOSTILE, used]) expect((await open(link)).status, `${name} ${JSON.stringify(link)}`).toBe(400)
    else expect([401, 403], name).toContain((await open(used)).status)
    if (name !== 'admin' && name !== 'own adviser') expect([401, 403, 409], name).toContain((await call('POST', '/consultation-slots/withdraw', { slot: theirs })).status)
  }
  // The refusal says nothing about whose link it was.
  const { body } = await people.adviser('POST', '/consultation-slots/open', { date: '2036-05-05', start: '10:00', end: '10:30', meetLink: used })
  expect(JSON.stringify(body)).not.toMatch(new RegExp(`${s.id}|${s.email}|${owner.id}|${used}`))
  expect(await row('consultation_slots', theirs)).toBe(before)
})

describe('Payload\'s own routes', () => {
  it('slots: an Admin reads all, an Adviser their own, nobody else any; nobody writes', async () => {
    for (const [name, call] of Object.entries(people)) {
      const { status, body } = await call('GET', `/consultation-slots?where[id][equals]=${slot}`)
      const { status: one } = await call('GET', `/consultation-slots/${slot}`)
      const sees = ['own adviser', 'admin'].includes(name)
      expect(JSON.stringify(body).includes(LINK), name).toBe(sees)
      expect(one === 200, name).toBe(sees)
      if (sees || name === 'adviser') expect(status).toBe(200)
      else expect(status, name).toBe(403)
    }
  })

  it('messages: Advisers and Admins read, nobody else; nobody writes', async () => {
    for (const [name, call] of Object.entries(people)) {
      const { body } = await call('GET', `/messages?where[id][equals]=${message}`)
      expect(JSON.stringify(body).includes(TEXT), name).toBe(ADVISERS.includes(name))
      expect((await call('GET', `/messages/${message}`)).status === 200, name).toBe(ADVISERS.includes(name))
    }
  })

  it('create, update and delete are closed to everyone, so no system field can be set', async () => {
    const before = [await row('consultation_slots', slot), await row('messages', message)]
    const count = async () => (await payload.db.pool.query('SELECT (SELECT count(*) FROM consultation_slots) + (SELECT count(*) FROM messages) AS n')).rows[0].n
    const rows = await count()
    const data = { student: student.id, senderUser: owner.id, senderAccount: student.id, body: 'x', readAt: '2020-01-01T00:00:00.000Z', adviser: owner.id, startsAt: '2035-01-01T10:00:00.000Z', meetLink: LINK, bookedBy: student.id, bookedByStaff: owner.id, cancelledAt: null }
    for (const [name, call] of Object.entries(people)) {
      for (const [collection, id] of [['consultation-slots', slot], ['messages', message]]) {
        for (const [method, path] of [['POST', ''], ['PATCH', `/${id}`], ['PATCH', `?where[id][equals]=${id}`], ['DELETE', `/${id}`], ['DELETE', `?where[id][equals]=${id}`]]) {
          const { status } = await call(method, `/${collection}${path}`, method === 'DELETE' ? undefined : data)
          expect([401, 403], `${method} ${collection}${path} as ${name}`).toContain(status)
        }
      }
    }
    expect([await row('consultation_slots', slot), await row('messages', message)]).toEqual(before)
    expect(await count()).toBe(rows)
  })
})

it('who booked for a student reaches the slot\'s Adviser and Admins only, on Payload\'s routes', async () => {
  const helper = await newStaff(payload, 'adviser')
  await payload.db.pool.query('UPDATE consultation_slots SET booked_by_staff_id = $2 WHERE id = $1', [slot, helper.id])
  for (const [name, call] of Object.entries(people)) {
    const found = []
    for (const path of ['/consultation-slots?depth=0&limit=100', '/consultation-slots/free', '/consultation-slots/mine', `/consultation-slots/${slot}`, `/consultation-slots?where[bookedByStaff][equals]=${helper.id}`, '/accounts/me', '/messages/mine']) {
      if (JSON.stringify((await call('GET', path)).body).includes(helper.id)) found.push(path)
    }
    expect(found.length, `${name}: ${found}`).toBe(['own adviser', 'admin'].includes(name) ? 3 : 0)
  }
})

describe('the Meet link', () => {
  it('reaches nobody but the booked student, the Adviser and an Admin, on any route', async () => {
    const routes = [
      '/consultation-slots', '/consultation-slots/free', '/consultation-slots/mine', `/consultation-slots/${slot}`, '/consultation-slots?depth=5&limit=0', '/messages/mine', '/messages?depth=5&limit=0', '/accounts?depth=5', '/users?depth=5', '/accounts/me', '/saved-items?depth=5',
      // The deepest and longest that anybody but staff may ask for; the ones above are refused for them.
      '/consultation-slots?depth=2&limit=100', '/messages?depth=2&limit=100', '/accounts?depth=2', '/users?depth=2', '/saved-items?depth=2',
    ]
    for (const [name, call] of Object.entries(people)) {
      const found = []
      for (const path of routes) if (JSON.stringify((await call('GET', path)).body).includes('only-these')) found.push(path)
      expect(found.length > 0, `${name}: ${found}`).toBe(['student', 'own adviser', 'admin'].includes(name))
      if (name === 'student') expect(found).toEqual(['/consultation-slots/mine'])
    }
  })

  it('cannot be guessed letter by letter through filters or sorting', async () => {
    for (const name of ['adviser', 'student', 'other student', 'sales', 'visitor']) {
      for (const path of ['/consultation-slots?where[meetLink][like]=only-these', '/consultation-slots/count?where[meetLink][like]=only-these', `/users?where[id][equals]=${owner.id}&sort=meetLink`]) {
        const { status, body } = await people[name]('GET', path)
        if (status === 200) expect(JSON.stringify(body), `${name} ${path}`).toMatch(/"totalDocs":0/)
      }
    }
  })

  it('stays closed if a GraphQL route is ever added', async () => {
    const query = '{ ConsultationSlots { docs { meetLink } } Messages { docs { body } } }'
    const ask = async (cookie?: string) =>
      JSON.stringify(
        await (
          await GRAPHQL_POST(config)(
            new Request('http://localhost:3000/api/graphql', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3000', ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ query }) }),
          )
        ).json(),
      )
    for (const cookie of [undefined, student.cookie]) {
      const answer = await ask(cookie)
      expect(answer).toContain('not allowed')
      expect(answer).not.toMatch(/only-these|ONLY-FOR/)
    }
  })
})

it('the staff pages show nothing to anyone but Advisers and Admins with 2-step passed', async () => {
  const id = crypto.randomUUID()
  const render = async (user: unknown) =>
    renderToStaticMarkup(await ConsultationsView({ payload, user, searchParams: { student: student.id } } as never)) + renderToStaticMarkup(await MessagesView({ payload, user, searchParams: { student: student.id } } as never))
  const refused = [
    null,
    ...(['editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const).map((role) => staff(id, role)),
    ...(['adviser', 'admin'] as const).flatMap((role) => [staff(id, role, false), { ...staff(id, role, false), hasTotp: true }, { ...staff(id, role), deactivatedAt: '2026-01-01T00:00:00.000Z' }]),
    { id: student.id, collection: 'accounts', kind: 'student' },
  ]
  for (const user of refused) {
    const html = await render(user)
    expect(html, JSON.stringify(user)).not.toMatch(/ONLY-FOR|only-these|@test\.invalid/)
    expect(html).toContain('not allowed')
  }
  expect(await render(staff(id, 'adviser'))).toContain(TEXT)
})
