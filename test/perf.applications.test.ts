import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { newAccount } from './accounts.helpers'
import { newStaff, payloadInstance, staff } from './helpers'

// Budgets for what Payload really asks the database, not for a copy of it: every SELECT of the operation is caught and
// run again with EXPLAIN. 8 KB pages, 9,000 applications (3 years, doc 07 section 10) with 2 KB of answers each.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  await newStaff(payload, 'adviser')
})
afterAll(() => payload.destroy())

type Query = { text: string; values?: unknown[] }
type Client = { query: (q: unknown, v?: unknown[]) => Promise<{ rows: unknown[] }> }

const PLAN = 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)'
type Plan = { 'QUERY PLAN': { Plan: Record<string, number>; 'Execution Time': number }[] }
const cost = (rows: unknown[]) => {
  const [{ Plan: plan, 'Execution Time': ms }] = (rows as Plan[])[0]['QUERY PLAN']
  return { pages: plan['Shared Hit Blocks'] + plan['Shared Read Blocks'], ms }
}

const measure = async (run: (req: PayloadRequest, explain: (query: string) => Promise<number>) => Promise<unknown>, studentId: string) => {
  const transactionID = (await payload.db.beginTransaction())!
  const pooled = await payload.db.pool.connect()
  let proto = Object.getPrototypeOf(pooled)
  while (!Object.hasOwn(proto, 'query')) proto = Object.getPrototypeOf(proto)
  pooled.release()
  const { db } = (payload.db as unknown as PostgresAdapter).sessions[transactionID]
  const caught: { client: Client; query: Query }[] = []
  try {
    await db.execute(`
      INSERT INTO applications (status, student_id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, answers, submitted_at, closed_at, outcome, created_at)
      SELECT (ARRAY['started', 'sent_to_iec', 'documents_needed', 'sent_to_university', 'offer', 'enrolled', 'refused', 'withdrawn'])[g % 8 + 1], CASE WHEN g <= 20 THEN '${studentId}'::uuid END,
        'Perf', 'perf@test.invalid', 'P', 'C', 'C', 9, 2027, jsonb_build_object('note', (SELECT string_agg(md5(g::text || i), '') FROM generate_series(1, 64) i)),
        CASE WHEN g % 8 > 0 THEN now() END, CASE WHEN g % 8 > 0 THEN now() END, CASE WHEN g % 8 > 0 THEN 'other'::enum_applications_outcome END, now() - g * interval '1 minute' FROM generate_series(1, 9000) g`)
    await db.execute(`INSERT INTO application_events (application_id, from_status, to_status, by_user_id, created_at) SELECT id, 'a', 'b', (SELECT id FROM users LIMIT 1), now() - interval '1 day' FROM applications, generate_series(1, 5) WHERE student_email = 'perf@test.invalid'`)
    await db.execute('ANALYZE applications; ANALYZE application_events')
    const req = await createLocalReq({}, payload)
    req.transactionID = transactionID
    const real = proto.query as Client['query']
    const spy = vi.spyOn(proto, 'query').mockImplementation(function (this: Client, ...args: unknown[]) {
      const [q, values] = args as [Query | string, unknown[] | undefined]
      const text = typeof q === 'string' ? q : q.text
      if (/^\s*(select|with)/i.test(text)) caught.push({ client: this, query: { text, values: values ?? (q as Query).values } })
      return (real as (...a: unknown[]) => never).apply(this, args)
    })
    await run(req, async (query) => cost((await db.execute(`${PLAN} ${query}`)).rows).pages)
    spy.mockRestore()
    const costs: ReturnType<typeof cost>[] = []
    for (const { client, query } of caught) costs.push(cost((await client.query(`${PLAN} ${query.text}`, query.values)).rows))
    const sum = (key: 'pages' | 'ms') => costs.reduce((total, c) => total + c[key], 0)
    return { queries: costs.length, pages: sum('pages'), ms: sum('ms'), each: costs.map((c, i) => ({ pages: c.pages, text: caught[i].query.text.slice(0, 60) })) }
  } finally {
    vi.restoreAllMocks()
    await payload.db.rollbackTransaction(transactionID)
  }
}

it('a student\'s list of applications with their history', async () => {
  const { id } = await newAccount(payload)
  const got = await measure(async (req) => {
    const { docs } = await payload.find({ collection: 'applications', req, overrideAccess: false, user: { id, collection: 'accounts', kind: 'student' } as never })
    expect(docs).toHaveLength(10)
    expect(docs[0].history!.docs).toHaveLength(5)
  }, id)
  // Measured: 4 queries, 389 pages: no name of a staff member is looked up for a student. Reading all of either table is over 600. The time is doc 06 section 10.
  expect(got.queries, JSON.stringify(got)).toBe(4)
  expect(got.pages, JSON.stringify(got)).toBeLessThanOrEqual(500)
  expect(got.ms, JSON.stringify(got)).toBeLessThan(100)
})

it('an Adviser\'s list, filtered by status, newest first', async () => {
  const { id } = await newAccount(payload)
  const got = await measure(async (req) => {
    const { docs } = await payload.find({ collection: 'applications', where: { status: { equals: 'offer' } }, sort: '-createdAt', depth: 0, req, overrideAccess: false, user: staff(crypto.randomUUID(), 'adviser') as never })
    expect(docs).toHaveLength(10)
  }, id)
  // ponytail: no index on the status (doc 07 4.5 has none), so the count reads the whole table: 3 to 10 ms. Add one on
  // (status, created_at) when this fails. No budget in pages: rows left over from earlier test runs count in a scan.
  // The rows themselves come from the index on created_at: 100 to 220 pages, and the whole table (over 800) without it.
  expect(got.each[1].pages, JSON.stringify(got)).toBeLessThanOrEqual(500)
  expect(got.queries, JSON.stringify(got)).toBe(2)
  expect(got.ms, JSON.stringify(got)).toBeLessThan(50)
})

it('one application with a long history: each staff member is looked up once', async () => {
  const { id } = await newAccount(payload)
  const people = await Promise.all([newStaff(payload, 'adviser'), newStaff(payload, 'admin')])
  const got = await measure(async (req) => {
    const { db } = (payload.db as unknown as PostgresAdapter).sessions[String(await req.transactionID)]
    const [{ id: one }] = (await db.execute(`SELECT id FROM applications WHERE student_id = '${id}' LIMIT 1`)).rows as { id: string }[]
    await db.execute(`INSERT INTO application_events (application_id, from_status, to_status, by_user_id) SELECT '${one}', 'a', 'b', (ARRAY['${people[0].id}', '${people[1].id}'])[g % 2 + 1]::uuid FROM generate_series(1, 50) g`)
    const doc = await payload.findByID({ collection: 'applications', id: one, req, overrideAccess: false, user: staff(crypto.randomUUID(), 'adviser') as never })
    expect(doc.history!.docs!.filter((e) => typeof e === 'object' && e.byName)).not.toHaveLength(0)
  }, id)
  // Measured: 178 pages. The first query is the one above; then the application, its history and each person
  // once: the 50 steps shown are the new ones, not the five older ones every application here has.
  expect(got.queries, JSON.stringify(got)).toBe(3 + people.length)
  expect(got.pages, JSON.stringify(got)).toBeLessThanOrEqual(300)
})

it.each([
  ['the count of open ones under the lock', 10, `SELECT offering_id FROM applications WHERE student_id = '$' AND closed_at IS NULL`],
  ['the history in a download or a delete (20 applications)', 200, `SELECT e.note FROM application_events e WHERE application_id IN (SELECT id FROM applications WHERE student_id = '$')`],
  ['copying a new name (20 applications)', 600, `UPDATE applications SET student_name = 'New' WHERE student_id = '$'`],
])('%s stays within %i pages', async (_, budget, query) => {
  const { id } = await newAccount(payload)
  await measure(async (_req, explain) => {
    const pages = await explain(query.replace('$', id))
    expect(pages).toBeLessThanOrEqual(budget)
  }, id)
})
