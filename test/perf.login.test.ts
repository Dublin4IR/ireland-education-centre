import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { payloadInstance } from './helpers'

// Budget: the staff login lookup by email reads at most 8 pages with 5,000 staff rows (index, not a scan).
const BUDGET_PAGES = 8

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

it(`login lookup by email stays within ${BUDGET_PAGES} pages`, async () => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    await c.query(`INSERT INTO users (name, role, email)
                   SELECT 'p' || g, 'editor', 'perf-' || g || '@test.invalid' FROM generate_series(1, 5000) g`)
    await c.query('ANALYZE users')
    const { rows } = await c.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM users WHERE email = 'perf-4321@test.invalid'`,
    )
    const plan = rows[0]['QUERY PLAN'][0].Plan
    const pages = plan['Shared Hit Blocks'] + plan['Shared Read Blocks']
    expect(pages, JSON.stringify(plan)).toBeLessThanOrEqual(BUDGET_PAGES)
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
})
