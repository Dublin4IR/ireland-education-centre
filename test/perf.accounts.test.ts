import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { payloadInstance } from './helpers'

// Budgets in 8 KB pages, with 5,000 accounts or counters in the table: an index lookup passes, a full scan does not.
// The counter's write measured 10 to 13 pages; a scan of its table is over 50.
const CASES = [
  {
    what: 'sign-in, sign-up and forgot-password lookup by email',
    budget: 8,
    seed: `INSERT INTO accounts (kind, name, email) SELECT 'student', 'p', 'perf-' || g || '@test.invalid' FROM generate_series(1, 5000) g`,
    table: 'accounts',
    query: `SELECT * FROM accounts WHERE email = 'perf-4321@test.invalid'`,
  },
  {
    what: 'email change lookup by token',
    budget: 8,
    seed: `INSERT INTO accounts (kind, name, email, pending_email_token_hash)
           SELECT 'student', 'p', 'perf-' || g || '@test.invalid', md5(g::text) FROM generate_series(1, 5000) g`,
    table: 'accounts',
    query: `SELECT id FROM accounts WHERE pending_email_token_hash = md5('4321')`,
  },
  {
    what: 'confirmation lookup by token',
    budget: 8,
    seed: `INSERT INTO accounts (kind, name, email, _verificationtoken)
           SELECT 'student', 'p', 'perf-' || g || '@test.invalid', md5(g::text) FROM generate_series(1, 5000) g`,
    table: 'accounts',
    query: `SELECT * FROM accounts WHERE _verificationtoken = md5('4321')`,
  },
  {
    what: 'the list of saved items (20 of 100,000)',
    budget: 30,
    seed: `INSERT INTO accounts (kind, name, email) SELECT 'student', 'p', 'perf-' || g || '@test.invalid' FROM generate_series(1, 5000) g;
           INSERT INTO saved_items (account_id) SELECT a.id FROM generate_series(1, 20), accounts a WHERE a.email LIKE 'perf-%'`,
    table: 'saved_items',
    query: `SELECT * FROM saved_items WHERE account_id = (SELECT account_id FROM saved_items LIMIT 1) ORDER BY created_at DESC LIMIT 10`,
  },
  {
    what: 'deleting one person from the sign-in log (10 of 50,000 rows)',
    budget: 60,
    seed: `INSERT INTO signin_log (account_id, success) SELECT md5((g % 5000)::text)::uuid, true FROM generate_series(1, 50000) g`,
    table: 'signin_log',
    query: `DELETE FROM signin_log WHERE account_id = md5('4321')::uuid`,
  },
  {
    what: 'form limit counter (one write)',
    budget: 20,
    seed: `INSERT INTO form_rate SELECT md5(g::text), date_trunc('hour', now()), 1 FROM generate_series(1, 5000) g`,
    table: 'form_rate',
    query: `INSERT INTO form_rate VALUES (md5('4321'), date_trunc('hour', now()), 1)
            ON CONFLICT (key_hash, hour) DO UPDATE SET count = form_rate.count + 1 RETURNING count`,
  },
]

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

it.each(CASES)('$what stays within $budget pages', async ({ budget, seed, table, query }) => {
  const c = await payload.db.pool.connect()
  try {
    await c.query(`VACUUM ${table}`) // dead rows that another file left would be counted as pages read
    await c.query('BEGIN')
    await c.query(seed)
    await c.query(`ANALYZE ${table}`)
    const { rows } = await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`)
    const plan = rows[0]['QUERY PLAN'][0].Plan
    expect(plan['Shared Hit Blocks'] + plan['Shared Read Blocks'], JSON.stringify(plan)).toBeLessThanOrEqual(budget)
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
})
