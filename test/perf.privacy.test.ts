import { PgDialect } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Db } from '../src/consultations/slots'
import { logPrivacy, privacyLogOf } from '../src/leads/data'
import { findPerson } from '../src/leads/person'
import { payloadInstance } from './helpers'

// The search of the staff privacy screen, on about five years of use (doc 07 section 10): 5,000 students with 3 closed
// applications and 6 papers each, 5,000 short records whose account is gone, 20,000 messages, 5,000 past consultations, 300 company people. Made in a
// transaction that is rolled back; nothing goes into the partial indexes of open applications, waiting papers or invites.
// The staff export has its budget in perf.export.test.ts, on the worst person.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

const TABLES = ['accounts', 'applications', 'student_documents', 'messages', 'signin_log', 'saved_items', 'consultation_slots', 'companies', 'company_members']
type Plan = Record<string, unknown> & { Plans?: Plan[] }
const nodes = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(nodes)]

it('finds a student with everything, a company person, a deleted account and nobody by the indexes, in few pages', async () => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    const run = (text: string) => c.query(text)
    await run(`INSERT INTO accounts (kind, name, email, _verified) SELECT CASE WHEN g <= 300 THEN 'company' ELSE 'student' END::enum_accounts_kind, 'p', 'perf-find-' || g || '@test.invalid', true FROM generate_series(1, 5300) g`)
    const mine = `(SELECT id, email FROM accounts WHERE email LIKE 'perf-find-%' AND kind = 'student') a`
    await run(`INSERT INTO applications (status, student_id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, submitted_at, closed_at, outcome)
      SELECT 'refused', a.id, 'p', a.email, 'P', 'C', 'C', 9, 2027, now(), now(), 'refused' FROM ${mine}, generate_series(1, 3)`)
    await run(`INSERT INTO applications (status, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, submitted_at, closed_at, outcome)
      SELECT 'withdrawn', 'p', 'perf-find-gone-' || g || '@test.invalid', 'P', 'C', 'C', 9, 2027, now(), now(), 'withdrawn' FROM generate_series(1, 5000) g`)
    await run(`INSERT INTO student_documents (application_id, student_id, doc_type, scan_status, filename, prefix, _objectkey, mime_type, filesize, original_name)
      SELECT p.id, p.student_id, 'cv', 'clean', gen_random_uuid() || '.pdf', 'docs', gen_random_uuid(), 'application/pdf', 1000, repeat('n', 200) FROM applications p, generate_series(1, 2) WHERE p.student_email LIKE 'perf-find-%'`)
    await run(`INSERT INTO messages (student_id, sender_account_id, body, read_at) SELECT a.id, a.id, repeat('m', 300), now() FROM ${mine}, generate_series(1, 4)`)
    await run(`INSERT INTO signin_log (account_id, success) SELECT a.id, true FROM ${mine}, generate_series(1, 5)`)
    await run(`INSERT INTO saved_items (account_id) SELECT a.id FROM ${mine}, generate_series(1, 2)`) // no course: that would need 10,000 of them
    await run(`INSERT INTO consultation_slots (starts_at, meet_link, booked_by_id) SELECT now() - interval '1 day', 'https://meet.google.com/abc-defg-hij', a.id FROM ${mine}`)
    await run(`INSERT INTO companies (name) SELECT 'perf-find-' || g FROM generate_series(1, 100) g`)
    await run(`INSERT INTO company_members (company_id, account_id, member_role) SELECT c.id, a.id, 'member' FROM (SELECT id, row_number() OVER () AS n FROM companies WHERE name LIKE 'perf-find-%') c
      JOIN (SELECT id, row_number() OVER () AS n FROM accounts WHERE email LIKE 'perf-find-%' AND kind = 'company') a ON a.n % 100 + 1 = c.n`)
    for (const table of TABLES) await run(`ANALYZE ${table}`)

    const dialect = new PgDialect()
    const measure = async (email: string) => {
      const plans: { pages: number; ms: number; scans: unknown[] }[] = []
      const db = {
        execute: async (query: SQL) => {
          const { sql: text, params } = dialect.sqlToQuery(query)
          const [plan] = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, params)).rows[0]['QUERY PLAN']
          plans.push({
            pages: plan.Plan['Shared Hit Blocks'] + plan.Plan['Shared Read Blocks'],
            ms: plan['Execution Time'],
            scans: nodes(plan.Plan).filter((n) => n['Node Type'] === 'Seq Scan').map((n) => n['Relation Name']),
          })
          return c.query(text, params)
        },
      } as unknown as Db
      const found = await findPerson(db, email)
      return { found, queries: plans.length, pages: plans.reduce((n, p) => n + p.pages, 0), ms: plans.reduce((n, p) => n + p.ms, 0), scans: plans.flatMap((p) => p.scans) }
    }
    const cases = {
      student: ['perf-find-2000@test.invalid', { account: { counts: { closedApplications: 3, messages: 4, signIns: 5, consultations: 1 } } }],
      company: ['perf-find-20@test.invalid', { account: { kind: 'company', companies: [{ lastPerson: false }] } }],
      gone: ['perf-find-gone-2000@test.invalid', { account: null, caseRecords: [{}] }],
      nobody: ['perf-find-nobody@test.invalid', { account: null, caseRecords: [] }],
    } as const
    for (const [name, [email, want]] of Object.entries(cases)) {
      const { found, ...got } = await measure(email)
      const measured = `${name} ${JSON.stringify(got)}`
      expect(found, measured).toMatchObject(want)
      // Small tables may be read whole: companies and their people number in the hundreds, and an unused invite has no
      // index of its own by address. The two lead tables are nearly empty here; perf.leads.test.ts proves their indexes on 20,000 rows.
      expect(got.scans.filter((t) => !['companies', 'company_members', 'quote_requests', 'signups'].includes(t as string)), measured).toEqual([])
      expect(got.queries, measured).toBeLessThanOrEqual(8)
      expect(got.pages, measured).toBeLessThan(120)
      expect(got.ms, measured).toBeLessThan(100)
    }
  } finally {
    await c.query('ROLLBACK')
    // The rows that were rolled back stay in the tables until a vacuum, and perf.accounts.test.ts then read 95 pages of them.
    for (const table of TABLES) await c.query(`VACUUM ${table}`)
    c.release()
  }
})

// Nothing deletes from the record, so it only grows: 100,000 rows here, far beyond what IEC will ever have.
it('the list of the newest 50 exports and deletions, and writing one, stay within their page budgets', async () => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    // Empty temporary copies hide the real tables, so nothing is left behind.
    for (const t of ['users', 'privacy_log']) await c.query(`CREATE TEMP TABLE ${t} (LIKE public.${t} INCLUDING ALL)`)
    await c.query(`INSERT INTO users (name, role, email) SELECT 'p' || g, 'admin', 'perf-' || g || '@test.invalid' FROM generate_series(1, 20) g`)
    await c.query(`INSERT INTO privacy_log (user_id, action, format, account_id, reference) SELECT u.id, 'export', 'json', gen_random_uuid(), 'REQ-' || g FROM users u, generate_series(1, 5000) g`)
    for (const t of ['users', 'privacy_log']) await c.query(`ANALYZE ${t}`)
    const dialect = new PgDialect()
    const measured: { pages: number; ms: number }[] = []
    const db = {
      execute: async (query: SQL) => {
        const { sql: text, params } = dialect.sqlToQuery(query)
        const [plan] = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, params)).rows[0]['QUERY PLAN']
        measured.push({ pages: ['Shared Hit', 'Shared Read', 'Local Hit', 'Local Read'].reduce((n, kind) => n + plan.Plan[`${kind} Blocks`], 0), ms: plan['Execution Time'] })
        return c.query(text, params)
      },
    } as unknown as Db
    const [{ id: by }] = (await c.query('SELECT id FROM users LIMIT 1')).rows
    const write = logPrivacy({ by, reference: 'REQ-014', account: by, action: 'delete' })
    await db.execute(write) // the first one warms the catalog
    await db.execute(write)
    const rows = await privacyLogOf(db)
    expect([rows.length, rows[0].reference, rows[0].by]).toEqual([50, 'REQ-014', 'p1'])
    const [, written, list] = measured
    expect(written.pages, JSON.stringify(measured)).toBeLessThanOrEqual(10)
    expect(list.pages, JSON.stringify(measured)).toBeLessThanOrEqual(60) // 43 on 21 Dec 2026; the whole table is over 1,000
    expect(list.ms, JSON.stringify(measured)).toBeLessThan(50)
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
})
