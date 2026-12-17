import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { deleteOldLeads, leadCounts, leadsOf } from '../src/leads/data'
import { api, fakeMail, settle, waiting } from './accounts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { q, quoteBody } from './leads.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let sales: Browser
const ROWS = 20_000
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  sales = new Browser()
  await sales.enrol((await newStaff(payload, 'sales')).email)
  await q(payload, `DELETE FROM quote_requests WHERE company_name LIKE 'perf-%'; DELETE FROM signups WHERE email LIKE 'perf-%'`)
  // Far more than Launch 1 expects (a few hundred a year), in the mix a real table has: mostly answered, some new.
  await q(payload, `
    INSERT INTO quote_requests (company_name, contact_name, email, topic, status, acted_on, created_at)
      SELECT 'perf-' || g, 'c', 'perf-' || g || '@test.invalid', 'Other', (CASE WHEN g % 100 = 0 THEN 'lost' ELSE (ARRAY['new','contacted','won'])[1 + g % 3] END)::enum_quote_requests_status,
        CASE WHEN g % 4 = 0 THEN NULL ELSE now() END, now() - make_interval(mins => g) FROM generate_series(1, ${ROWS}) g;
    INSERT INTO signups (email, pillar, is_adult, unsubscribe_token_hash, confirmed_at, created_at)
      SELECT 'perf-' || g || '@test.invalid', (ARRAY['2','3','5'])[1 + g % 3]::enum_signups_pillar, true, 'perf-hash-' || g,
        CASE WHEN g % 2 = 0 THEN now() END, now() - make_interval(mins => g) FROM generate_series(1, ${ROWS}) g;
`)
  // Not in the same call: VACUUM cannot run inside a transaction. Rows left dead by an earlier run would change the plan.
  for (const table of ['quote_requests', 'signups']) await q(payload, `VACUUM ANALYZE ${table}`)
})
afterAll(async () => {
  await q(payload, `DELETE FROM quote_requests WHERE company_name LIKE 'perf-%'; DELETE FROM signups WHERE email LIKE 'perf-%'`)
  vi.unstubAllEnvs()
  await payload.destroy()
})

const buffers = async (query: string, values: unknown[] = []) => {
  const { rows } = await payload.db.pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`, values)
  const plan = rows[0]['QUERY PLAN'][0]
  const pages = (node: Record<string, unknown>): number => Number(node['Shared Hit Blocks'] ?? 0) + Number(node['Shared Read Blocks'] ?? 0)
  return { pages: pages(plan.Plan), text: JSON.stringify(plan.Plan) }
}

describe(`with ${ROWS} quote requests and ${ROWS} sign-ups`, () => {
  it('a page of the staff list reads few pages, by an index, and answers in a second', async () => {
    // 'lost' is 1% of the rows: without the (status, created_at) index the plan walks the date index and throws
    // most rows away, or reads the whole table. Both read hundreds of pages.
    const page = await buffers(`SELECT * FROM quote_requests WHERE status = 'lost' ORDER BY created_at DESC LIMIT 50`)
    expect(page.text).toContain('quote_requests_status_created_at_idx')
    expect(page.pages).toBeLessThan(60)
    const common = await buffers(`SELECT * FROM quote_requests WHERE status = 'new' ORDER BY created_at DESC LIMIT 50`)
    // Which index serves a common status is the planner's choice (the date index is as cheap when a third of rows match);
    // the budget is what counts. The rare status above is the one that proves the compound index.
    expect(common.pages).toBeLessThan(60)
    const from = performance.now()
    const res = await sales.send('GET', '/quote-requests?where[status][equals]=new&where[pillar][equals]=4&sort=-createdAt&limit=50')
    expect(res.status).toBe(200)
    expect(res.body.docs).toHaveLength(50)
    expect(performance.now() - from).toBeLessThan(1000)
  })

  it('the counts take one pass over each table and under a second', async () => {
    const from = performance.now()
    const counts = await leadCounts(payload)
    expect(performance.now() - from).toBeLessThan(1000)
    expect(counts.quotesByStatus.new).toBeGreaterThanOrEqual(ROWS / 4)
    expect(counts.quotesByStatus.lost).toBeGreaterThanOrEqual(ROWS / 100)
    expect(counts.signupsByPillar['5'].total).toBeGreaterThanOrEqual(ROWS / 3 - 1)
  })

  it('the privacy search by email uses the indexes and reads almost nothing', async () => {
    const quote = await buffers(`SELECT * FROM quote_requests WHERE email = $1`, ['perf-777@test.invalid'])
    expect(quote.text).toContain('quote_requests_email_idx')
    expect(quote.pages).toBeLessThan(15)
    const signup = await buffers(`SELECT * FROM signups WHERE email = $1`, ['perf-777@test.invalid'])
    expect(signup.text).toContain('signups_email_pillar_idx')
    expect(signup.pages).toBeLessThan(15)
    const from = performance.now()
    expect((await leadsOf(payload.db.drizzle, 'perf-777@test.invalid')).quoteRequests).toHaveLength(1)
    expect(performance.now() - from).toBeLessThan(200)
  })

  it('looking up a token reads almost nothing', async () => {
    const lookup = await buffers(`SELECT id FROM signups WHERE unsubscribe_token_hash = $1`, ['perf-hash-777'])
    expect(lookup.text).toContain('signups_unsubscribe_token_hash_idx')
    expect(lookup.pages).toBeLessThan(15)
  })

  it('a quote request and a sign-up each answer within half a second', async () => {
    const mail = fakeMail(payload)
    const t0 = performance.now()
    expect((await api('POST', '/quote-requests/submit', quoteBody())).status).toBe(200)
    expect(performance.now() - t0).toBeLessThan(500)
    const t1 = performance.now()
    const email = `perf-new-${crypto.randomUUID()}@test.invalid` // the hourly limit per address remembers earlier runs
    expect((await api('POST', '/signups/subscribe', { email, pillar: '2', isAdult: true })).status).toBe(200)
    expect(performance.now() - t1).toBeLessThan(500)
    await settle()
    expect(mail.map((m) => m.to)).toContain(email)
  })

  // The cap is 50 rows or 10% of the table. These tables hold 40,000 rows, so the cap is 4,000 or so; the job is measured
  // on a realistic worst case that is still allowed (a retention period lowered by a few months), then on one that is not.
  const old = (n: number) => q(payload, `
      INSERT INTO quote_requests (company_name, contact_name, email, topic, created_at)
        SELECT 'perf-old-' || g, 'c', 'perf-old-' || g || '@test.invalid', 'Other', now() - interval '2 years' FROM generate_series(1, ${n}) g;
      INSERT INTO signups (email, pillar, is_adult, unsubscribe_token_hash, created_at)
        SELECT 'perf-old-' || g || '@test.invalid', '5', true, 'perf-old-hash-' || g, now() - interval '2 years' FROM generate_series(1, ${n}) g`)
  const left = async (table: string, col: string) => (await q(payload, `SELECT count(*)::int AS n FROM ${table} WHERE ${col} LIKE 'perf-old-%'`))[0].n as number

  it('a run under the cap removes 2,000 old quotes and 2,000 old sign-ups in under 3 seconds', async () => {
    await old(2000)
    const from = performance.now()
    const result = await deleteOldLeads(payload)
    expect(performance.now() - from).toBeLessThan(3000)
    expect(result.quoteRequests).toBeGreaterThanOrEqual(2000)
    expect(result.signups).toBeGreaterThanOrEqual(2000)
    expect(await left('quote_requests', 'company_name')).toBe(0)
    expect((await q(payload, `SELECT count(*)::int AS n FROM quote_requests WHERE company_name LIKE 'perf-%'`))[0].n).toBe(ROWS) // today's rows stay
  })

  it('a run over the cap stops in under 3 seconds, rolls back, and leaves every row', async () => {
    await old(8000) // more than a tenth of 28,000 rows
    const before = (await q(payload, `SELECT (SELECT count(*)::int FROM quote_requests) AS a, (SELECT count(*)::int FROM signups) AS b`))[0]
    const from = performance.now()
    await expect(deleteOldLeads(payload)).rejects.toMatchObject({ name: 'TooManyToDelete' })
    expect(performance.now() - from).toBeLessThan(3000)
    expect((await q(payload, `SELECT (SELECT count(*)::int FROM quote_requests) AS a, (SELECT count(*)::int FROM signups) AS b`))[0]).toEqual(before)
    expect(await left('quote_requests', 'company_name')).toBe(8000)
    await q(payload, `DELETE FROM quote_requests WHERE company_name LIKE 'perf-old-%'; DELETE FROM signups WHERE email LIKE 'perf-old-%'`)
  })
})
