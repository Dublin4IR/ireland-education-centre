import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { fakeMail, waiting } from './accounts.helpers'
import { applicant, staffBrowser } from './applications.helpers'
import { asUser, correct, dayOf, staffHtml } from './birthDate.helpers'
import { statements } from './connections.helpers'
import { payloadInstance } from './helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))
vi.mock('@payloadcms/ui', async () => (await import('./birthDate.helpers')).panel)

// Correcting a date of birth, and showing it on the page of the application, among 5,000 students with 2 applications each and
// 5 steps in each. Statements sent (BEGIN and COMMIT included) and 8 kB pages of all of them, from pg_stat_statements.
// The login check alone is in every staff request. The correction may add 8: BEGIN, the application (whose
// account?), the lock on the account, the lock on the application, the date, the row of who did it, COMMIT, and one to spare.
// The page may add 2 reads by key.
const BUDGETS = { login: { statements: 4, pages: 40 }, correction: { statements: 12, pages: 110 }, page: { statements: 2, pages: 12 } }

let payload: Payload
const q = async (text: string) => (await payload.db.pool.query(text)).rows
const TABLES = 'accounts, applications, application_events'
beforeAll(async () => {
  payload = await payloadInstance()
  fakeMail(payload)
  payload.logger.level = 'silent'
  await q('CREATE SCHEMA perf')
  await q('CREATE EXTENSION pg_stat_statements SCHEMA perf')
  await q(`INSERT INTO accounts (kind, name, email, date_of_birth, _verified) SELECT 'student', 'p', 'perf-born-' || g || '@test.invalid', '1987-04-03T00:00:00Z', true FROM generate_series(1, 5000) g`)
  await q(`INSERT INTO applications (status, student_id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, submitted_at, closed_at, outcome)
           SELECT 'refused', a.id, 'p', a.email, 'P', 'C', 'C', 9, 2027, now(), now(), 'refused' FROM accounts a, generate_series(1, 2) WHERE a.email LIKE 'perf-born-%'`)
  await q(`INSERT INTO application_events (application_id, from_status, to_status) SELECT p.id, 'a', 'b' FROM applications p, generate_series(1, 5) WHERE p.student_email LIKE 'perf-born-%'`)
  await q(`VACUUM (FULL, ANALYZE) ${TABLES}, users, users_sessions`)
})
afterAll(async () => {
  await q('DROP SCHEMA perf CASCADE')
  await q(`DELETE FROM application_events WHERE application_id IN (SELECT id FROM applications WHERE student_email LIKE 'perf-born-%')`)
  await q(`DELETE FROM applications WHERE student_email LIKE 'perf-born-%'`)
  await q(`DELETE FROM accounts WHERE email LIKE 'perf-born-%'`)
  await q(`VACUUM (FULL, ANALYZE) ${TABLES}`) // or the next file reads the space of the deleted rows
  await payload.destroy()
})

const pagesSoFar = async () =>
  Number((await q(`SELECT coalesce(sum(shared_blks_hit + shared_blks_read), 0) AS n FROM perf.pg_stat_statements
                   WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND query NOT LIKE '%pg_stat_statements%'`))[0].n)
const measure = async (run: () => Promise<unknown>) => {
  const before = await pagesSoFar()
  const sent = await statements(payload, run)
  return { statements: sent, pages: (await pagesSoFar()) - before }
}
const within = (got: { statements: number; pages: number }, budget: typeof got) => {
  expect(got.statements, JSON.stringify(got)).toBeLessThanOrEqual(budget.statements)
  expect(got.pages, JSON.stringify(got)).toBeLessThanOrEqual(budget.pages)
}

it('the login check, which every staff request makes', async () => {
  const admin = await staffBrowser(payload, 'admin')
  within(await measure(() => admin.send('GET', '/users/me')), BUDGETS.login)
})

it('a correction stays within its budget', async () => {
  const admin = await staffBrowser(payload, 'admin')
  const s = await applicant(payload, { dateOfBirth: '1987-04-03T00:00:00.000Z' })
  const id = await s.sent()
  expect((await correct(admin, id, '1987-04-03', '1987-03-04')).status).toBe(200) // the first one also reads the catalog
  let status = 0
  const got = await measure(async () => (status = (await correct(admin, id, '1987-03-04', '1987-04-03')).status))
  expect([status, await dayOf(payload, s.id)]).toEqual([200, '1987-04-03'])
  within(got, BUDGETS.correction)
})

it('the date on the page of an application stays within its budget', async () => {
  const user = await asUser(payload, (await staffBrowser(payload, 'adviser')).id)
  const id = await (await applicant(payload, { dateOfBirth: '1987-04-03T00:00:00.000Z' })).sent()
  const data = await payload.findByID({ collection: 'applications', id, depth: 0 })
  await staffHtml(payload, user, id, data)
  let html = ''
  const got = await measure(async () => (html = await staffHtml(payload, user, id, data)))
  expect(html).toContain('3 April 1987')
  within(got, BUDGETS.page)
})
