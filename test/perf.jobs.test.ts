import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { overdueFacts } from '../src/jobs/overdueFacts'
import { api } from './accounts.helpers'
import { payloadInstance } from './helpers'

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  vi.stubEnv('CRON_SECRET', 'fake-cron-secret-1234')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})

// A night's work far above what Launch 1 expects. Vercel ends a request after some minutes; this must stay in seconds.
it('the clean-ups remove 5,000 rows each within 3 seconds', async () => {
  await payload.db.pool.query(`
    INSERT INTO form_rate SELECT 'perf-' || g, now() - interval '2 days', 1 FROM generate_series(1, 5000) g;
    INSERT INTO signin_log (at, success) SELECT now() - interval '3 years', false FROM generate_series(1, 5000) g;
    INSERT INTO accounts (kind, name, email, _verified, created_at)
      SELECT 'student', 'p', 'perf-job-' || g || '@test.invalid', false, now() - interval '40 days' FROM generate_series(1, 5000) g`)
  for (const task of ['clear-old-logs', 'unconfirmed-accounts']) {
    const from = performance.now()
    expect((await api('POST', `/jobs/${task}`, undefined, { headers: { authorization: 'Bearer fake-cron-secret-1234' } })).status).toBe(200)
    expect(performance.now() - from, task).toBeLessThan(3000)
  }
  const { rows } = await payload.db.pool.query(`SELECT
    (SELECT count(*)::int FROM form_rate WHERE key_hash LIKE 'perf-%') + (SELECT count(*)::int FROM signin_log WHERE at < now() - interval '2 years')
    + (SELECT count(*)::int FROM accounts WHERE email LIKE 'perf-job-%') AS n`)
  expect(rows[0].n).toBe(0)
})

it('the overdue list takes at most 2 seconds', async () => {
  const from = performance.now()
  await overdueFacts(payload)
  expect(performance.now() - from).toBeLessThan(2000)
})
