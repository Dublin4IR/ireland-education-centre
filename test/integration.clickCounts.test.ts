import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CLICKS_SQL, leadCounts } from '../src/leads/data'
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
