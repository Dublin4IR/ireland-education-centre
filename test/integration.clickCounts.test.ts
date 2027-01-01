import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ACCOUNTS_SQL, APPLICATIONS_SQL, CLICKS_SQL, leadCounts } from '../src/leads/data'
import { FIXED_STATUSES } from '../src/db/applications'
import { newAccount } from './accounts.helpers'
import { payloadInstance } from './helpers'
import { word } from './public.helpers'

// The counts screen shows clicks on short links as numbers only (T1-21). Who may see them is the endpoint's rule for the
// quote and sign-up counts (security.leads.test.ts checks every role); this is about the numbers and what they cost.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(async () => {
  await payload.db.pool.query(`DELETE FROM click_daily WHERE page_path LIKE '/clickcount-%'`)
  await payload.destroy()
})
const q = (text: string, values: unknown[] = []) => payload.db.pool.query(text, values)

describe('click counts', () => {
  it('count all time and the last 30 days by kind of link, as numbers only', async () => {
    const before = (await leadCounts(payload)).clicksByKind
    const id = (await q(`INSERT INTO short_links (slug, target_url, kind) VALUES ($1, 'https://x.test.invalid', 'other') RETURNING id`, [`cc-${word()}`])).rows[0].id
    await q(`INSERT INTO click_daily (short_link_id, page_path, day, count) VALUES ($1, '/clickcount-a', current_date, 3), ($1, '/clickcount-b', current_date - 29, 4), ($1, '/clickcount-a', current_date - 31, 10)`, [id])
    const after = (await leadCounts(payload)).clicksByKind
    expect(after.other.total - (before.other?.total ?? 0)).toBe(17)
    expect(after.other.last30Days - (before.other?.last30Days ?? 0)).toBe(7)
    expect(Object.keys(after.other).sort()).toEqual(['last30Days', 'total'])
    expect(JSON.stringify(after)).not.toMatch(/clickcount|cc-|x\.test/) // no link, page or address
  })

  it('clicks on a link that has been removed are counted apart', async () => {
    const before = (await leadCounts(payload)).clicksByKind.removed?.total ?? 0
    await q(`INSERT INTO click_daily (short_link_id, page_path, day, count) VALUES (gen_random_uuid(), '/clickcount-gone', current_date, 5)`)
    expect((await leadCounts(payload)).clicksByKind.removed.total - before).toBe(5)
  })

  // Row 35: the kind is not required, so a live link can have none.
  it('clicks on a live link without a kind are not counted as removed', async () => {
    const before = (await leadCounts(payload)).clicksByKind
    const id = (await q(`INSERT INTO short_links (slug, target_url) VALUES ($1, 'https://x.test.invalid') RETURNING id`, [`cc-${word()}`])).rows[0].id
    await q(`INSERT INTO click_daily (short_link_id, page_path, day, count) VALUES ($1, '/clickcount-none', current_date, 7)`, [id])
    const after = (await leadCounts(payload)).clicksByKind
    expect(after.removed?.total ?? 0).toBe(before.removed?.total ?? 0)
    expect(after['no kind'].total - (before['no kind']?.total ?? 0)).toBe(7)
  })

  it('one pass over 20,000 rows stays in a pages budget and under a second', async () => {
    await q(`INSERT INTO click_daily (short_link_id, page_path, day, count) SELECT gen_random_uuid(), '/clickcount-' || g, current_date - (g % 400), 1 FROM generate_series(1, 20000) g`)
    await q('VACUUM FULL ANALYZE click_daily') // space left by an earlier run would change the count
    const { rows } = await q(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${CLICKS_SQL}`)
    const plan = rows[0]['QUERY PLAN'][0]
    const pages = Number(plan.Plan['Shared Hit Blocks'] ?? 0) + Number(plan.Plan['Shared Read Blocks'] ?? 0)
    // One pass over click_daily, and the short-link table once for the join; the table sizes are read, not assumed,
    // because the shared test database holds short links from other tests.
    const [{ clicks, links }] = (await q(`SELECT pg_relation_size('click_daily') / 8192 AS clicks, pg_relation_size('short_links') / 8192 AS links`)).rows
    const budget = Math.ceil(Number(clicks) * 1.25 + Number(links)) + 20
    expect(pages, `the click counts read ${pages} pages (budget ${budget}: ${clicks} of click_daily, ${links} of short_links)`).toBeLessThanOrEqual(budget)
    const from = performance.now()
    await leadCounts(payload)
    expect(performance.now() - from).toBeLessThan(1000)
  })
})

describe('accounts and applications', () => {
  const apply = (status: string, n = 1) =>
    q(`INSERT INTO applications (status, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, submitted_at)
       SELECT $1::varchar, 'clickcount Sam', 'clickcount@x.test.invalid', 'P', 'C', 'K', 9, 2027, CASE WHEN $1::varchar <> 'started' THEN now() END FROM generate_series(1, $2::int)`, [status, n])
  const gone = () => q(`DELETE FROM applications WHERE student_name = 'clickcount Sam'`)
  afterAll(async () => {
    await gone()
    await q(`DELETE FROM accounts WHERE name = 'clickcount perf'`)
  })

  it('count students, company people and applications by status, a status with none as 0, in the order of the settings', async () => {
    const before = await leadCounts(payload)
    expect(Object.keys(before.applicationsByStatus).slice(0, 8)).toEqual(FIXED_STATUSES)
    for (const n of Object.values(before.applicationsByStatus)) expect(Number.isInteger(n)).toBe(true)
    await newAccount(payload)
    await newAccount(payload)
    await newAccount(payload, { kind: 'company', dateOfBirth: undefined })
    await apply('offer', 2)
    await apply('zz_removed_status') // a status that is no longer in the settings is not lost
    const after = await leadCounts(payload)
    expect(after.accountsByKind).toEqual({ student: before.accountsByKind.student + 2, company: before.accountsByKind.company + 1 })
    expect(after.applicationsByStatus).toEqual({ ...before.applicationsByStatus, offer: before.applicationsByStatus.offer + 2, zz_removed_status: 1 })
    expect(JSON.stringify(after)).not.toMatch(/clickcount|test\.invalid|@/)
  })

  it('no account and no application at all shows zeros', async () => {
    const c = await payload.db.pool.connect()
    try {
      await c.query('BEGIN')
      await c.query('DELETE FROM applications')
      const none = (await c.query(APPLICATIONS_SQL)).rows
      expect(none.slice(0, 8)).toEqual(FIXED_STATUSES.map((status) => ({ status, n: 0 })))
      expect(none.every(({ n }) => n === 0)).toBe(true)
    } finally {
      await c.query('ROLLBACK')
      c.release()
    }
  })

  it('one pass over each table with 20,000 rows, and under a second', async () => {
    await apply('started', 20_000)
    await q(`INSERT INTO accounts (kind, name, email) SELECT 'student', 'clickcount perf', 'clickcount-' || g || '@x.test.invalid' FROM generate_series(1, 20000) g`)
    for (const [table, query] of [['applications', APPLICATIONS_SQL], ['accounts', ACCOUNTS_SQL]]) {
      await q(`VACUUM FULL ANALYZE ${table}`)
      const { Plan } = (await q(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`)).rows[0]['QUERY PLAN'][0]
      const [{ size }] = (await q(`SELECT pg_relation_size('${table}') / 8192 AS size`)).rows
      expect(Plan['Shared Hit Blocks'] + Plan['Shared Read Blocks'], table).toBeLessThanOrEqual(Number(size) + 20)
    }
    const from = performance.now()
    await leadCounts(payload)
    expect(performance.now() - from).toBeLessThan(1000)
    await gone()
    await q(`DELETE FROM accounts WHERE name = 'clickcount perf'`)
    for (const table of ['applications', 'accounts']) await q(`VACUUM FULL ANALYZE ${table}`)
  })
})
