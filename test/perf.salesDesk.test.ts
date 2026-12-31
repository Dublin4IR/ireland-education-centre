import type { SQL } from '@payloadcms/db-postgres/drizzle'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { payloadInstance } from './helpers'

// The two boxes of Sales with 1,000 companies, 50 people in this one and 20,000 quotes: at most 100 ms each, all their
// queries together (measured 31 Dec 2026: 5, 2 and 4 ms). Then everything is taken away again.
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('@payloadcms/ui', () => ({ useFormFields: () => false }))
let payload: Payload
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const TABLES = ['company_members', 'quote_requests', 'companies', 'accounts']
const clear = async () => {
  await q(`DELETE FROM company_members WHERE company_id IN (SELECT id FROM companies WHERE name LIKE 'Desk perf %')`)
  await q(`DELETE FROM quote_requests WHERE company_name LIKE 'Desk perf %'`)
  await q(`DELETE FROM companies WHERE name LIKE 'Desk perf %'`)
  await q(`DELETE FROM accounts WHERE email LIKE 'desk-perf-%'`)
}
beforeAll(async () => {
  payload = await payloadInstance()
  await clear()
  await q(`INSERT INTO companies (name) SELECT 'Desk perf ' || g FROM generate_series(1, 1000) g`)
  await q(`INSERT INTO accounts (kind, name, email, _verified) SELECT 'company', 'p', 'desk-perf-' || g || '@test.invalid', true FROM generate_series(1, 5040) g`)
  await q(`INSERT INTO company_members (company_id, account_id, member_role)
    SELECT c.id, a.id, 'member' FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM companies WHERE name LIKE 'Desk perf %') c
    JOIN (SELECT id, row_number() OVER (ORDER BY id) AS n FROM accounts WHERE email LIKE 'desk-perf-%') a ON c.n = CASE WHEN a.n <= 5000 THEN 1 + a.n % 1000 ELSE 1 END`)
  await q(`INSERT INTO company_members (company_id, invite_email, member_role, invite_token_hash, invite_expires_at)
    SELECT (SELECT id FROM companies WHERE name LIKE 'Desk perf %' ORDER BY id LIMIT 1), 'desk-perf-wait-' || g || '@test.invalid', 'company_admin', 'desk' || g, now() + interval '7 days' FROM generate_series(1, 5) g`)
  await q(`INSERT INTO quote_requests (company_name, contact_name, email, topic, company_id)
    SELECT 'Desk perf ' || (1 + g % 2000), 'Sam', 'desk-quote-' || g || '@test.invalid', 'Other', CASE WHEN g % 2 = 0 THEN c.ids[1 + g % 1000] END
    FROM generate_series(1, 20000) g, (SELECT array_agg(id) AS ids FROM companies WHERE name LIKE 'Desk perf %') c`)
  for (const t of TABLES) await q(`ANALYZE ${t}`)
}, 60_000)
afterAll(async () => {
  await clear()
  for (const t of TABLES) await q(`VACUUM (FULL, ANALYZE) ${t}`)
  await payload.destroy()
}, 60_000)

it('the people list with 1,000 companies and 50 people, and the box on a quote, stay under 100 ms', async () => {
  const { CompanyPeople, QuoteCompany } = await import('../src/components/CompanyPeople')
  const req = await createLocalReq({ user: { id: crypto.randomUUID(), role: 'admin', collection: 'users', _strategy: 'totp' } as never }, payload)
  const [{ id: company }] = await q(`SELECT id FROM companies WHERE name LIKE 'Desk perf %' ORDER BY id LIMIT 1`)
  const [{ id: linked }] = await q('SELECT id FROM quote_requests WHERE company_id IS NOT NULL AND company_name LIKE $1 LIMIT 1', ['Desk perf %'])
  const [{ id: alone }] = await q(`SELECT id FROM quote_requests WHERE company_id IS NULL AND company_name = 'Desk perf 2'`)
  const measured: Record<string, { ms: number; queries: number }> = {}
  for (const [name, draw, id] of [['people', CompanyPeople, company], ['linked quote', QuoteCompany, linked], ['quote with a hint', QuoteCompany, alone]] as const) {
    await draw({ data: { id }, payload, req }) // warm
    const execute = vi.spyOn(payload.db.drizzle, 'execute') as unknown as { mock: { calls: SQL[][] }; mockRestore: () => void }
    const started = performance.now()
    const drawn = (await draw({ data: { id }, payload, req }))! as unknown as { props: { people?: unknown[]; like?: unknown[] } }
    measured[name] = { ms: performance.now() - started, queries: execute.mock.calls.length }
    execute.mockRestore()
    if (name === 'people') expect(drawn.props.people).toHaveLength(50)
    if (name === 'quote with a hint') expect(drawn.props.like).toHaveLength(1)
  }
  for (const [name, { ms, queries }] of Object.entries(measured)) {
    expect(ms, name).toBeLessThan(100)
    expect(queries, name).toBeLessThanOrEqual(3)
  }
})

it('making a member the company admin, and the refusal of an invite to a member, stay under 100 ms', async () => {
  const sales = await staffBrowser(payload, 'sales')
  const rows = await q(`SELECT m.id, a.email, m.company_id FROM company_members m JOIN accounts a ON a.id = m.account_id JOIN companies c ON c.id = m.company_id
    WHERE c.name LIKE 'Desk perf %' ORDER BY m.company_id, m.id LIMIT 2`)
  const timed = async (path: string, body: object, status: number) => {
    const started = performance.now()
    const res = await sales.send('POST', `/company-members/${path}`, body)
    const ms = performance.now() - started
    expect(res.status, JSON.stringify(res.body)).toBe(status)
    return ms
  }
  const lead = (at: number) => timed('set-role', { member: rows[at].id, role: 'company_admin' }, at ? 409 : 200)
  await timed('set-role', { member: crypto.randomUUID(), role: 'company_admin' }, 404) // warm
  const invite = () => timed('invite', { company: rows[0].company_id, email: rows[0].email, role: 'company_admin' }, 409)
  const measured = { made: await lead(0), refused: await lead(1), 'no invite': await invite() }
  for (const [name, ms] of Object.entries(measured)) expect(ms, `${name}: ${JSON.stringify(measured)}`).toBeLessThan(100)
})
