import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { signInsSql, staffChangesSql } from '../src/signInLogRead'
import { payloadInstance } from './helpers'

// A year of sign-ins far above what Launch 1 expects (the log is cleared after 12 months), and none of them wrong:
// the worst case for "wrong only", which then walks the whole log. Measured on a busy machine: 7, 834 and 4 pages, under 10 ms each.
let payload: Payload
const ROWS = 100_000
const q = (text: string, values: unknown[] = []) => payload.db.pool.query(text, values)
const empty = () => q('TRUNCATE signin_log, totp_reset_log')
beforeAll(async () => {
  payload = await payloadInstance()
  await empty()
  await q(`INSERT INTO signin_log (account_id, success, at) SELECT gen_random_uuid(), true, now() - make_interval(mins => ${ROWS} - g) FROM generate_series(1, ${ROWS}) g`)
  await q('INSERT INTO totp_reset_log (user_id, reset_by) SELECT gen_random_uuid(), gen_random_uuid() FROM generate_series(1, 5000)')
  await q('VACUUM ANALYZE signin_log')
  await q('VACUUM ANALYZE totp_reset_log')
})
afterAll(async () => {
  await empty()
  await payload.destroy()
})
const cost = async (text: string) => {
  const { Plan, 'Execution Time': ms } = (await q(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`)).rows[0]['QUERY PLAN'][0]
  console.info(`sign-in log perf: ${Plan['Shared Hit Blocks'] + Plan['Shared Read Blocks']} pages, ${ms.toFixed(1)} ms`)
  return { pages: Plan['Shared Hit Blocks'] + Plan['Shared Read Blocks'], ms, plan: JSON.stringify(Plan) }
}

it('the newest 200 sign-ins come from the end of the log, not from the whole of it', async () => {
  const { pages, ms, plan } = await cost(signInsSql(false))
  expect(plan).toContain('signin_log_pkey')
  expect(pages).toBeLessThan(1000) // 200 look-ups of a person at 2 to 3 pages each, and a few pages of the log
  expect(ms).toBeLessThan(50)
})
it('"wrong only" with no wrong one at all walks the log once, in under 200 ms', async () => {
  const [{ size }] = (await q(`SELECT (pg_relation_size('signin_log') + pg_relation_size('signin_log_pkey')) / 8192 AS size`)).rows
  const { pages, ms } = await cost(signInsSql(true))
  expect(pages).toBeLessThanOrEqual(Number(size) * 1.1 + 50)
  expect(ms).toBeLessThan(200)
})
it('the newest 100 changes to staff logins read few pages', async () => {
  const { pages, ms, plan } = await cost(staffChangesSql)
  expect(plan).toContain('totp_reset_log_pkey')
  expect(pages).toBeLessThan(500)
  expect(ms).toBeLessThan(50)
})
