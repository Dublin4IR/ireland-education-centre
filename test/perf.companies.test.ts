import { drizzle } from '@payloadcms/db-postgres/drizzle/node-postgres'
import { PgDialect } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import { createHash } from 'node:crypto'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Db } from '../src/consultations/slots'
import { sql } from '@payloadcms/db-postgres'
import { deleteExpiredInvites, inviteFor, membersOf, membershipsOf, quotesOf, roleIn } from '../src/companies/data'
import { notKeptByCompany } from '../src/leads/data'
import { payloadInstance } from './helpers'

// The company home and the member list (M10): at most 100 ms and a few pages each, on many years of use: 2,000 companies
// of 10 people, 50,000 quote requests (half of them linked), and one large company of 300 people and 200 quotes, in
// temporary copies that hide the real tables.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

it('the company home, the member list and the invite page stay within 100 ms and their page budgets', async () => {
  const c = await payload.db.pool.connect()
  const TABLES = ['accounts', 'companies', 'company_members', 'quote_requests']
  try {
    await c.query('BEGIN')
    for (const t of TABLES) await c.query(`CREATE TEMP TABLE ${t} (LIKE public.${t} INCLUDING ALL) ON COMMIT DROP`)
    await c.query(`INSERT INTO companies (name) SELECT 'Company ' || g FROM generate_series(1, 2000) g`)
    await c.query(`INSERT INTO accounts (kind, name, email, _verified) SELECT 'company', 'p', 'perf-' || g || '@test.invalid', true FROM generate_series(1, 20300) g`)
    // Ten people in each company, the first an admin; the large one gets 300.
    await c.query(`
      INSERT INTO company_members (company_id, account_id, member_role)
      SELECT co.id, a.id, CASE WHEN a.n % 10 = 0 THEN 'company_admin' ELSE 'member' END::enum_company_members_member_role
      FROM (SELECT id, row_number() OVER (ORDER BY name) - 1 AS n FROM companies) co
      JOIN (SELECT id, row_number() OVER (ORDER BY email) - 1 AS n FROM accounts) a ON a.n / 10 = co.n AND a.n < 20000`)
    const big = (await c.query(`SELECT id FROM companies WHERE name = 'Company 1'`)).rows[0].id as string
    await c.query(`INSERT INTO company_members (company_id, account_id, member_role) SELECT $1, id, 'member' FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM company_members m WHERE m.account_id = a.id)`, [big])
    await c.query(`
      INSERT INTO company_members (company_id, invite_email, member_role, invite_token_hash, invite_expires_at)
      SELECT $1, 'waiting-' || g || '@test.invalid', 'member', md5(g::text), now() + interval '7 days' FROM generate_series(1, 20) g`, [big])
    await c.query(`
      INSERT INTO quote_requests (company_name, contact_name, email, topic, company_id, company_note, created_at)
      SELECT 'Q', 'Sam', 'q-' || g || '@test.invalid', 'Other', CASE WHEN g % 2 = 0 THEN co.ids[1 + g % 2000] END,
        repeat('n', 500), now() - g * interval '1 hour'
      FROM generate_series(1, 50000) g, (SELECT array_agg(id ORDER BY name) AS ids FROM companies) co`)
    // One invite per company whose link ended 8 days ago, for the daily job.
    await c.query(`
      INSERT INTO company_members (company_id, invite_email, member_role, invite_token_hash, invite_expires_at)
      SELECT id, 'ended-' || id || '@test.invalid', 'member', md5('e' || id), now() - interval '8 days' FROM companies`)
    await c.query(`UPDATE quote_requests SET company_id = $1 WHERE id IN (SELECT id FROM quote_requests WHERE company_id IS NULL LIMIT 200)`, [big])
    for (const t of TABLES) await c.query(`ANALYZE ${t}`)
    const admin = (await c.query(`SELECT account_id FROM company_members WHERE company_id = $1 AND member_role = 'company_admin' LIMIT 1`, [big])).rows[0].account_id as string

    const real = drizzle({ client: c }) as unknown as Db
    // Every statement a function sends is explained on the same rows first; its pages are added up. Then it runs for real
    // and is timed, warm, as a page asks it again and again.
    const measure = async (run: (db: Db) => Promise<unknown>) => {
      const sum = { pages: 0, rows: 0, ms: 0 }
      const execute = async (query: SQL) => {
        const { sql: text, params } = new PgDialect().sqlToQuery(query)
        const plan = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, params)).rows[0]['QUERY PLAN'][0].Plan
        for (const key of ['Shared Hit Blocks', 'Shared Read Blocks', 'Local Hit Blocks', 'Local Read Blocks']) sum.pages += plan[key]
        sum.rows += plan['Actual Rows']
        return real.execute(query)
      }
      await run({ execute } as unknown as Db)
      const started = performance.now()
      await run(real)
      sum.ms = performance.now() - started
      return sum
    }
    const cases: [string, number, number, (db: Db) => Promise<unknown>][] = [
      // name, pages at most, rows at least (measured 18 Dec 2026: 6, 44, 280, 3 and 8 pages, all under 6 ms)
      ['the companies of a person', 12, 1, (db) => membershipsOf(db, admin)],
      ["a company's quotes", 80, 200, (db) => quotesOf(db, big)],
      ["a company's people", 400, 320, (db) => membersOf(db, big, admin)],
      ['a role in a company', 8, 1, (db) => roleIn(db, big, admin)],
      ['the invite page', 12, 1, (db) => inviteFor(db, md5(1))],
      // The daily leads job, once a day: the same rule as its delete, read (a whole pass over the table, about 3,700 pages
      // here); and the expired invites (rows: a delete reports none). Measured 18 Dec 2026: 3,959 and 2,051 pages.
      ['old quotes no joined company keeps', 5000, 20000, (db) => db.execute(sql`SELECT id FROM quote_requests WHERE ${notKeptByCompany} AND created_at < now() - interval '1 year'`)],
      ['the expired invites', 3000, 0, (db) => deleteExpiredInvites(db)],
    ]
    const measured: Record<string, { pages: number; rows: number; ms: number }> = {}
    for (const [name, , , run] of cases) measured[name] = await measure(run)
    for (const [name, most, least] of cases) {
      const seen = `${name}: ${JSON.stringify(measured)}`
      expect(measured[name].rows, seen).toBeGreaterThanOrEqual(least)
      expect(measured[name].pages, seen).toBeLessThanOrEqual(most)
      expect(measured[name].ms, seen).toBeLessThan(100)
    }
    // Each page as a whole: the home of an admin (companies, then quotes) and the list (companies, then people).
    const page = async (...runs: ((db: Db) => Promise<unknown>)[]) => {
      const started = performance.now()
      for (const run of runs) await run(real)
      return performance.now() - started
    }
    expect((await c.query(`SELECT count(*)::int AS n FROM company_members WHERE invite_expires_at < now()`)).rows[0].n).toBe(0)
    expect(await page((db) => membershipsOf(db, admin), (db) => quotesOf(db, big))).toBeLessThan(100)
    expect(await page((db) => membershipsOf(db, admin), (db) => membersOf(db, big, admin))).toBeLessThan(100)
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
})

// The stored invite hashes here are md5 of a number, made by the database; the lookup is the same.
const md5 = (n: number) => createHash('md5').update(String(n)).digest('hex')
