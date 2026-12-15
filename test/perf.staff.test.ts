import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { payloadInstance } from './helpers'

// Budgets in 8 kB pages, measured on far more rows than expected: 200 staff (20 Admins), 50,000 sign-ins.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

type Client = { query: (text: string) => Promise<{ rows: Record<string, never>[] }> }
const pages = async (c: Client, query: string) => {
  const { rows } = await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`)
  const plan = rows[0]['QUERY PLAN'][0]['Plan']
  return plan['Shared Hit Blocks'] + plan['Shared Read Blocks'] + plan['Local Hit Blocks'] + plan['Local Read Blocks']
}

it('sign-in log and Admin check stay within their page budgets', async () => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    // Empty temporary copies, indexes included, hide the real tables: rows left by other tests do not count.
    for (const t of ['users', 'signin_log', 'totp_reset_log']) await c.query(`CREATE TEMP TABLE ${t} (LIKE public.${t} INCLUDING ALL)`)
    await c.query(`INSERT INTO users (name, role, email, hash, salt)
                   SELECT 'p' || g, (CASE WHEN g <= 20 THEN 'admin' ELSE 'editor' END)::enum_users_role, 'perf-' || g || '@test.invalid',
                          repeat('h', 86), repeat('s', 64) FROM generate_series(1, 200) g`)
    await c.query(`INSERT INTO signin_log (user_id, success, at)
                   SELECT u.id, true, now() - g * interval '1 hour' FROM users u, generate_series(1, 250) g`)
    await c.query('ANALYZE users')
    await c.query('ANALYZE signin_log')
    const [{ id }] = (await c.query(`SELECT id FROM users WHERE email = 'perf-100@test.invalid'`)).rows
    // First one warms the catalog, so the budget measures the query itself.
    await c.query(`INSERT INTO signin_log (user_id, success) VALUES (NULL, false)`)
    await c.query(`INSERT INTO totp_reset_log (user_id, reset_by) VALUES ('${id}', '${id}')`)

    const insert = `INSERT INTO signin_log (user_id, success) VALUES ((SELECT id FROM users WHERE email = 'perf-100@test.invalid'), false) RETURNING id`
    const [{ id: logId }] = (await c.query(insert)).rows
    const measured = {
      'write a sign-in': await pages(c, insert),
      'mark it as a success': await pages(c, `UPDATE signin_log SET success = true WHERE id = ${logId} AND user_id = '${id}' RETURNING id`),
      'last 20 sign-ins of one person': await pages(c, `SELECT * FROM signin_log WHERE user_id = '${id}' ORDER BY at DESC LIMIT 20`),
      'lock this person and every active Admin': await pages(
        c,
        `SELECT id, role, deactivated_at IS NOT NULL AS off, totp_secret FROM users
         WHERE id = '${id}' OR (role = 'admin' AND deactivated_at IS NULL) ORDER BY id FOR UPDATE`,
      ),
      'write a 2-step reset': await pages(c, `INSERT INTO totp_reset_log (user_id, reset_by) VALUES ('${id}', '${id}')`),
    }
    const budget: Record<keyof typeof measured, number> = {
      'write a sign-in': 20,
      'mark it as a success': 15,
      'last 20 sign-ins of one person': 30,
      'lock this person and every active Admin': 40,
      'write a 2-step reset': 10,
    }
    for (const [name, max] of Object.entries(budget)) {
      expect(measured[name as keyof typeof measured], `${name}: ${JSON.stringify(measured)}`).toBeLessThanOrEqual(max)
    }
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
})

it('reading each settings record takes one query', async () => {
  // Counts the statements on the wire, so an extra round trip per page view is noticed.
  for (const slug of ['site-settings', 'retention-settings'] as const) {
    let queries = 0
    const client = payload.db.pool as unknown as { query: (...a: unknown[]) => unknown }
    const real = client.query
    client.query = function (...a: unknown[]) {
      queries++
      return real.apply(this, a)
    }
    try {
      await payload.findGlobal({ slug })
    } finally {
      client.query = real
    }
    expect(queries, slug).toBe(1)
  }
})
