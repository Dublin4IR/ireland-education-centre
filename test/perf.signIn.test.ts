import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { newEmail, PASSWORD } from './accounts.helpers'
import { statements } from './connections.helpers'
import { payloadInstance } from './helpers'
import { anyAddress, hashes, person, signIn, SLUGS, WRONG } from './signIn.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// What one sign-in asks of the database, with 5,000 people and 5,000 counters in the tables: statements sent (BEGIN and
// COMMIT included) and 8 kB pages of all of them together. The pages come from Postgres's own count (pg_stat_statements).
// Measured on 24 Dec 2026, before the limit of 20 and the limits per address: right 16 statements and 80 pages (accounts), 15 and
// 54 (users); wrong 6 and 43, 5 and 52. The budgets leave room for counting the address twice, giving that back, and counting
// the try. A refused request counts the address and nothing else.
const BUDGETS = { right: { statements: 22, pages: 180 }, wrong: { statements: 12, pages: 110 }, refused: { statements: 3, pages: 40 } }

let payload: Payload
const q = async (text: string) => (await payload.db.pool.query(text)).rows
const TABLES = ['accounts', 'users', 'form_rate']
beforeAll(async () => {
  payload = await payloadInstance()
  vi.stubEnv('VERCEL', '1')
  await q('CREATE SCHEMA perf')
  await q('CREATE EXTENSION pg_stat_statements SCHEMA perf')
  await q(`INSERT INTO accounts (kind, name, email, _verified) SELECT 'student', 'p', 'perf-' || g || '@test.invalid', true FROM generate_series(1, 5000) g`)
  await q(`INSERT INTO users (name, role, email) SELECT 'p', 'editor', 'perf-' || g || '@test.invalid' FROM generate_series(1, 5000) g`)
  await q(`INSERT INTO form_rate SELECT 'perf-' || md5(g::text), date_trunc('hour', now()), 1 FROM generate_series(1, 5000) g`)
  for (const t of TABLES) await q(`VACUUM ANALYZE ${t}`)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await q('DROP SCHEMA perf CASCADE')
  for (const t of ['accounts', 'users']) await q(`DELETE FROM ${t} WHERE email LIKE 'perf-%'`)
  await q(`DELETE FROM form_rate WHERE key_hash LIKE 'perf-%'`)
  for (const t of TABLES) await q(`VACUUM (FULL, ANALYZE) ${t}`) // or the next file reads the space of 5,000 deleted rows
  await payload.destroy()
})
beforeEach(() => void (hashes.length = 0))

const pagesSoFar = async () =>
  Number((await q(`SELECT coalesce(sum(shared_blks_hit + shared_blks_read), 0) AS n FROM perf.pg_stat_statements
                   WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND query NOT LIKE '%pg_stat_statements%'`))[0].n)
const measure = async (run: () => ReturnType<typeof signIn>) => {
  const before = await pagesSoFar()
  let status = 0
  const sent = await statements(payload, async () => ({ status } = await run()))
  return { status, statements: sent, pages: (await pagesSoFar()) - before }
}

it.each(SLUGS)('%s: a right sign-in, a wrong one and a refused one stay within their budgets', async (slug) => {
  const p = await person(payload, slug)
  const ip = anyAddress()
  await signIn(p) // the first of all may do more
  const right = await measure(() => signIn(p, PASSWORD, { ip }))
  const wrong = await measure(() => signIn(p, WRONG, { ip }))
  const nobody = { slug, email: newEmail() }
  for (let i = 0; i < 10; i++) await signIn(nobody, WRONG, { ip })
  hashes.length = 0
  const refused = await measure(() => signIn(nobody, WRONG, { ip }))
  const label = JSON.stringify({ right, wrong, refused })
  for (const [what, seen] of Object.entries({ right, wrong, refused })) {
    const budget = BUDGETS[what as keyof typeof BUDGETS]
    expect(seen.statements, `${what}, statements: ${label}`).toBeLessThanOrEqual(budget.statements)
    expect(seen.pages, `${what}, pages: ${label}`).toBeLessThanOrEqual(budget.pages)
  }
  expect([right.status, wrong.status, refused.status]).toEqual([200, 401, 429])
  expect(hashes).toEqual([])
})
