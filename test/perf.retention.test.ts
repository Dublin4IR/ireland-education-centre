import { drizzle } from '@payloadcms/db-postgres/drizzle/node-postgres'
import { PgDialect } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { companyInUse, RULES, unused, type Kind, type Periods } from '../src/jobs/due'
import { stoppedRunsOf } from '../src/jobs/stopped'
import { deleteOldPapers, deleteUnusedAccounts } from '../src/jobs/retention'
import { sql } from '@payloadcms/db-postgres'
import { payloadInstance } from './helpers'
import { ago, clean, newCase, newPerson, noAdapter, NOW, workingMail } from './retention.helpers'

// The nightly deletions (M11), each once a night, so one pass over its table is fine and an index would only cost writes. The
// budget is pages read on many years of use: 60,000 applications, 40,000 accounts and 5,000 companies, in temporary copies that
// hide the real tables. The leads rule is measured in perf.companies.test.ts.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(async () => {
  await clean(payload)
  noAdapter(payload)
  await payload.destroy()
})
const P: Periods = { tier1Months: 12, tier2Months: 72, leadsMonths: 12, unconfirmedAccountDays: 30, signinLogMonths: 12, dormantAccountMonths: 24, dormantWarningDays: 30, emptyCompanyMonths: 12 }

it('finding what is due stays within 500 ms and its page budget for every job', async () => {
  const c = await payload.db.pool.connect()
  const TABLES = ['accounts', 'applications', 'consultation_slots', 'companies', 'company_members', 'stopped_runs']
  try {
    await c.query('BEGIN')
    for (const t of TABLES) await c.query(`CREATE TEMP TABLE ${t} (LIKE public.${t} INCLUDING ALL) ON COMMIT DROP`)
    await c.query(`
      INSERT INTO accounts (kind, name, email, _verified, last_signin_at, dormant_warned_at)
      SELECT 'student', 'p', 'perf-' || g || '@test.invalid', true, now() - g * interval '1 hour', CASE WHEN g > 30000 THEN now() - interval '40 days' END FROM generate_series(1, 40000) g`)
    // Six years of closed cases, most of them already through tier 1, and 5,000 open ones.
    await c.query(`
      INSERT INTO applications (student_id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, status, submitted_at, closed_at, outcome, answers, papers_deleted_at)
      SELECT a.id, 'p', 'p@test.invalid', 'P', 'C', 'K', 9, 2026, CASE WHEN g <= 5000 THEN 'offer' ELSE 'enrolled' END, now() - g * interval '1 hour', CASE WHEN g > 5000 THEN now() - g * interval '1 hour' END,
        CASE WHEN g > 5000 THEN 'enrolled'::enum_applications_outcome END, CASE WHEN g < 9000 THEN jsonb_build_object('note', repeat('x', 800)) END, CASE WHEN g >= 9000 THEN now() END
      FROM generate_series(1, 60000) g JOIN (SELECT id, row_number() OVER (ORDER BY email) AS n FROM accounts) a ON a.n = 1 + g % 40000`)
    await c.query(`INSERT INTO companies (name, empty_since) SELECT 'Company ' || g, CASE WHEN g % 10 = 0 THEN now() - interval '2 years' END FROM generate_series(1, 5000) g`)
    await c.query(`INSERT INTO company_members (company_id, account_id, member_role) SELECT co.id, a.id, 'member' FROM (SELECT id, row_number() OVER () AS n FROM companies WHERE empty_since IS NULL) co JOIN (SELECT id, row_number() OVER () AS n FROM accounts) a ON a.n / 5 = co.n`)
    await c.query(`INSERT INTO stopped_runs (job, counts, total, confirmed_by, confirmed_at) SELECT 'delete-old-papers', '{}', g, gen_random_uuid(), now() FROM generate_series(1, 2000) g`)
    for (const t of TABLES) await c.query(`ANALYZE ${t}`)

    const pages = async (query: SQL) => {
      const { sql: text, params } = new PgDialect().sqlToQuery(query)
      const result = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, params)).rows[0]['QUERY PLAN'][0]
      const plan = result.Plan
      return { pages: ['Shared Hit Blocks', 'Shared Read Blocks', 'Local Hit Blocks', 'Local Read Blocks'].reduce((sum, k) => sum + plan[k], 0), rows: plan['Actual Rows'] as number, ms: result['Execution Time'] as number }
    }
    const BUDGETS: [Kind, number, number][] = [
      // pages at most, rows at least (measured 21 Dec 2026: 2,102, 341, 1,303, 1,303 and 1,048 pages, all under 20 ms)
      ['papers', 3000, 200],
      ['cases', 3000, 7000],
      ['warnings', 2000, 12000],
      ['unusedAccounts', 2000, 9000],
      ['companies', 1500, 500],
    ]
    for (const [kind, atMost, atLeast] of BUDGETS) {
      const { table, where } = RULES[kind]
      const m = await pages(sql`SELECT id FROM ${sql.identifier(table)} WHERE ${where(new Date(), P)} ORDER BY id`)
      expect(m.rows, `${kind}: rows`).toBeGreaterThanOrEqual(atLeast) // so the numbers are about real work
      expect(m.pages, `${kind}: pages`).toBeLessThanOrEqual(atMost)
      expect(m.ms, `${kind}: ms`).toBeLessThan(500)
    }
    // The two notes the jobs keep on the rows, as the same conditions read (measured: 1,303 and 14,548 pages, 18 and 6 ms).
    const now = new Date()
    for (const [name, query, atMost] of [
      ['old warnings to take back', sql`SELECT id FROM accounts WHERE dormant_warned_at IS NOT NULL AND (${unused(now, P)}) IS NOT TRUE`, 2000],
      ['companies whose note changes', sql`SELECT id FROM companies WHERE ${companyInUse(now)} = (empty_since IS NOT NULL)`, 25_000],
    ] as const) {
      const m = await pages(query)
      expect(m.pages, `${name}: pages`).toBeLessThanOrEqual(atMost)
      expect(m.ms, `${name}: ms`).toBeLessThan(500)
    }
    const started = performance.now()
    expect(await stoppedRunsOf(drizzle({ client: c }) as never)).toHaveLength(50)
    expect(performance.now() - started).toBeLessThan(100)
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
})

it('the log lines of deleted files are found, counted and cleared within a page budget', async () => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    await c.query('CREATE TEMP TABLE document_access_log (LIKE public.document_access_log INCLUDING ALL) ON COMMIT DROP')
    // Six years: 36,000 files with five lines each. Every second file was deleted, one a night or so is due: 60 files, 360 lines.
    await c.query(`
      WITH files AS (SELECT gen_random_uuid() AS id, gen_random_uuid() AS student, g FROM generate_series(1, 36000) g),
      lines AS (INSERT INTO document_access_log (document_id, student_id, actor_user_id, action, at)
        SELECT id, student, gen_random_uuid(), 'view', now() - interval '13 months' - (g + n) * interval '1 hour' FROM files, generate_series(1, 5) n)
      INSERT INTO document_access_log (document_id, student_id, action, at)
        SELECT id, student, 'delete', CASE WHEN g <= 120 THEN now() - interval '12 months' - g * interval '1 hour' - interval '1 day' ELSE now() - g * interval '10 minutes' END FROM files WHERE g % 2 = 0`)
    await c.query('ANALYZE document_access_log')
    const measure = async (query: SQL) => {
      const { sql: text, params } = new PgDialect().sqlToQuery(query)
      const result = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, params)).rows[0]['QUERY PLAN'][0]
      const pages = ['Shared Hit Blocks', 'Shared Read Blocks', 'Local Hit Blocks', 'Local Read Blocks'].reduce((sum, k) => sum + result.Plan[k], 0)
      return { pages, ms: result['Execution Time'] as number, plan: JSON.stringify(result.Plan) }
    }
    const due = RULES.fileLog.where(new Date(), P)
    expect((await c.query('SELECT count(*)::int AS n FROM document_access_log')).rows[0].n).toBe(198_000)
    const [count, clear] = [await measure(sql`SELECT count(*) FROM document_access_log WHERE ${due}`), await measure(sql`DELETE FROM document_access_log WHERE ${due}`)]
    expect((await c.query('SELECT count(*)::int AS n FROM document_access_log')).rows[0].n).toBe(198_000 - 360)
    // Two passes over the log once a night (measured 28 Dec 2026: 4,816 and 5,176 pages, 50 ms each).
    expect(count.pages, count.plan).toBeLessThanOrEqual(7000)
    expect(clear.pages, clear.plan).toBeLessThanOrEqual(7000)
    for (const m of [count, clear]) expect(m.ms, m.plan).toBeLessThan(500)
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
})

it('a full night at the cap (50 cases with papers, 50 warnings) is done within 10 seconds', async () => {
  await clean(payload)
  workingMail(payload)
  const [closed, lastSignin] = [await ago(payload, '13 months'), await ago(payload, '30 months')]
  for (let i = 0; i < 50; i++) {
    await newCase(payload, { closed })
    await newPerson(payload, { lastSignin })
  }
  const started = performance.now()
  expect(await deleteOldPapers(payload, NOW)).toEqual({ papers: 50 })
  expect(await deleteUnusedAccounts(payload, NOW)).toEqual({ warnings: 50, unusedAccounts: 0 })
  expect(performance.now() - started).toBeLessThan(10_000) // measured 21 Dec 2026: 1.5 seconds
})
