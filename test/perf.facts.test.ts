import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { createLocalReq, type CollectionSlug, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { admin, editor, link, op, publish, rich, uid } from './facts.helpers'
import { payloadInstance } from './helpers'

// Payload runs the real call, access rules included, over 40 partners, 4,000 courses and 8,000 offerings inside
// a transaction that is rolled back. Every statement it sends is recorded, then measured on the same rows.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  await payload.db.pool.query('TRUNCATE partners CASCADE') // universities that other files left change the query plans
})
afterAll(() => payload.destroy())
// Rolled-back seeds leave dead rows behind, which would count as pages in the next measurement.
beforeEach(() => payload.db.pool.query('VACUUM partners, campuses, courses, offerings'))

type Sql = { text: string; values: unknown[] }
type Client = { query: (...args: never[]) => unknown }
const record = async (client: Client, run: () => Promise<unknown>): Promise<Sql[]> => {
  const { pool } = payload.db
  const real = pool.query
  const seen: Sql[] = []
  pool.query = ((q: { text: string }, values: unknown[]) => {
    seen.push({ text: q.text, values })
    return Reflect.apply(client.query, client, [q, values])
  }) as typeof pool.query
  try {
    await run()
  } finally {
    pool.query = real
  }
  return seen
}

const PARTNER = uid()
const COURSE = uid()
const CAMPUS = uid()
const SEED = `
  INSERT INTO partners (id, name, _status) SELECT CASE WHEN g = 1 THEN '${PARTNER}'::uuid ELSE gen_random_uuid() END, 'perf', 'published' FROM generate_series(1, 40) g;
  INSERT INTO campuses (id, partner_id, name, _status) VALUES ('${CAMPUS}', '${PARTNER}', 'perf', 'published');
  INSERT INTO courses (id, partner_id, title, slug, level, _status, review_due)
    SELECT CASE WHEN g = 1 AND p.id = '${PARTNER}' THEN '${COURSE}'::uuid ELSE gen_random_uuid() END, p.id, 'perf', 'perf-' || g,
      (ARRAY['bachelor', 'master', 'diploma', 'short'])[1 + g % 4]::enum_courses_level, 'published', now() + (g - 1 || ' days')::interval - interval '1 hour'
    FROM partners p, generate_series(1, 100) g WHERE p.name = 'perf';
  INSERT INTO offerings (course_id, campus_id, intake_month, intake_year, _status)
    SELECT c.id, '${CAMPUS}', m, 2027, 'published' FROM courses c, (VALUES (1), (9)) v(m) WHERE c.title = 'perf';
  ANALYZE partners; ANALYZE campuses; ANALYZE courses; ANALYZE offerings;`

const find = (collection: CollectionSlug, where: unknown, user?: unknown, sort?: string) => () =>
  payload.find({ collection, where, user, limit: 10, depth: 0, sort, overrideAccess: false } as Parameters<typeof payload.find>[0])

// Pages for the whole call, every statement added up.
it.each([
  ['public course filter by partner and level', 60, 3, () => find('courses', { partner: { equals: PARTNER }, level: { equals: 'master' } })],
  ['public offerings of a course at a campus', 60, 3, () => find('offerings', { course: { equals: COURSE }, campus: { equals: CAMPUS } })],
  ['overdue courses for an Editor', 100, 2, () => find('courses', { reviewDue: { less_than: new Date().toISOString() } }, editor(), 'reviewDue')],
])('%s stays within %i pages', async (name, budget, count, query) => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    await c.query(SEED)
    const statements = await record(c, query())
    expect(statements.length, `${name}: statements`).toBe(count)
    let pages = 0
    let rows = 0
    const plans = []
    for (const { text, values } of statements) {
      const plan = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, values)).rows[0]['QUERY PLAN'][0].Plan
      pages += plan['Shared Hit Blocks'] + plan['Shared Read Blocks']
      rows = Math.max(rows, plan['Actual Rows'])
      plans.push(plan)
    }
    expect(rows, `${name}: the query must find rows`).toBeGreaterThan(0)
    expect(pages, `${name}: ${JSON.stringify(plans)}`).toBeLessThanOrEqual(budget)
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
})

it('a guide page with 20 links to other pages reads them in one go', async () => {
  const pages = await Promise.all(Array.from({ length: 20 }, () => publish(payload, 'pages')))
  const guide = await publish(payload, 'guide-pages', {
    body: rich(...pages.map((p) => link({ linkType: 'internal', doc: { relationTo: 'pages', value: p.id } }))),
  })
  const c = await payload.db.pool.connect()
  try {
    const statements = await record(c, () => payload.findByID({ collection: 'guide-pages', id: guide.id, depth: 1, overrideAccess: false }))
    expect(statements.length).toBe(2) // the guide, then all 20 pages together
  } finally {
    c.release()
  }
})

it("an Editor's save reads the archive date once, by the row's id; an Admin's not at all", async () => {
  const transactionID = (await payload.db.beginTransaction())!
  try {
    const { db } = (payload.db as unknown as PostgresAdapter).sessions[transactionID]
    await db.execute(SEED)
    const pooled = await payload.db.pool.connect()
    let proto = Object.getPrototypeOf(pooled)
    while (!Object.hasOwn(proto, 'query')) proto = Object.getPrototypeOf(proto)
    pooled.release()
    const locks = async (user: unknown) => {
      const sent = vi.spyOn(proto as Client, 'query')
      const req = await createLocalReq({}, payload)
      req.transactionID = transactionID
      await op(payload, 'update', 'courses', { subject: 'x' }, { id: COURSE, user, overrideAccess: false, draft: true, req } as never)
      const texts = sent.mock.calls.map(([q]) => (q as string | Sql))
      sent.mockRestore()
      return texts.filter((q): q is Sql => typeof q !== 'string' && /FOR (NO KEY )?UPDATE/.test(q.text))
    }
    expect(await locks(admin())).toEqual([])
    const [lock, ...more] = await locks(editor())
    expect(more).toEqual([])
    expect(lock).toBeDefined()
    const client = (db as unknown as { session: { client: { query: (text: string, values: unknown[]) => Promise<{ rows: { 'QUERY PLAN': { Plan: Record<string, number> }[] }[] }> } } }).session.client
    const plan = (await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${lock.text}`, lock.values)).rows[0]['QUERY PLAN'][0].Plan
    expect(plan['Actual Rows']).toBe(1)
    expect(plan['Shared Hit Blocks'] + plan['Shared Read Blocks'], JSON.stringify(plan)).toBeLessThanOrEqual(12) // one row out of 4,000
  } finally {
    vi.restoreAllMocks()
    await payload.db.rollbackTransaction(transactionID)
  }
})
