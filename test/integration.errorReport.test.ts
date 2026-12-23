import config from '@payload-config'
import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { handleEndpoints, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { onRequestError } from '../src/instrumentation'
import { clearReports, raw, reports, sentryAnswers, stopFakeSentry, useFakeSentry } from './fakeSentry'
import { payloadInstance } from './helpers'
import { Browser, PASSWORD } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

const SECRET = 'nobody-somebody@test.invalid'
let payload: Payload
let now = 1_900_000_000_000
beforeAll(async () => {
  payload = await payloadInstance()
  await useFakeSentry()
})
beforeEach(() => {
  clearReports()
  now += 2 * 60 * 60 * 1000 // past the hour in which the same error is reported once
  vi.spyOn(Date, 'now').mockImplementation(() => now)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})
afterAll(async () => {
  stopFakeSentry()
  await payload.destroy()
})

// A real refusal by the real database, with a person's address in the query's values.
const breakQueries = () => {
  const { drizzle } = payload.db as unknown as PostgresAdapter
  const execute = drizzle.execute.bind(drizzle)
  return vi.spyOn(drizzle, 'execute').mockImplementation((() => execute(sql`SELECT ${SECRET}::uuid`)) as never)
}
// Straight to the handler: `Browser` refuses a 500, which openapi.json rightly does not list for search.
const search = (q: string) =>
  new Browser().visit(() => handleEndpoints({ config, request: new Request(`http://localhost/api/search?q=${encodeURIComponent(q)}`) }))
const arrived = (count: number) => vi.waitFor(() => expect(reports).toHaveLength(count), { timeout: 5000 })

it('reports a request that fails in the database, without the values, and answers as before', async () => {
  breakQueries()
  const res = await search(SECRET)
  expect(res.status).toBe(500)
  await arrived(1)
  const [{ value, stacktrace }] = reports[0].exception.values
  expect(value).toMatch(/\(22P02\)$/)
  expect(stacktrace!.frames.some((f) => f.in_app && f.filename.startsWith('src/'))).toBe(true)
  expect(raw.join()).not.toContain('nobody-somebody')
})

it('reports a scheduled job that fails, with its name', async () => {
  vi.stubEnv('CRON_SECRET', 'a-secret-for-this-test')
  const broken = breakQueries()
  const res = await new Browser().fetch('POST', '/jobs/clear-old-logs', undefined, { authorization: 'Bearer a-secret-for-this-test' })
  broken.mockRestore()
  await payload.db.drizzle.execute(sql`DELETE FROM payload_jobs WHERE task_slug = 'clear-old-logs'`)
  expect(res.status).toBe(500)
  await vi.waitFor(() => expect(reports.map((r) => r.transaction)).toContain('job clear-old-logs'), { timeout: 5000 })
})

it('reports nothing for a wrong password or a page that is not there', async () => {
  const visitor = new Browser()
  expect((await visitor.fetch('POST', '/accounts/login', JSON.stringify({ email: SECRET, password: PASSWORD }))).status).toBe(401)
  expect((await visitor.fetch('GET', '/no-such-thing')).status).toBe(404)
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(raw).toEqual([])
})

it('reports a page through the hook of Next: its pattern, never the address, the headers or the text', async () => {
  const token = 'one-time-token-1234567890'
  const error = Object.assign(new Error(`no account ${SECRET}`), { digest: '77' })
  await onRequestError(error, { path: `/account/confirm?token=${token}`, method: 'GET', headers: { cookie: `payload-token=${token}` } }, {
    routerKind: 'App Router',
    routePath: '/account/confirm',
    routeType: 'render',
    renderSource: 'react-server-components',
    revalidateReason: undefined,
  })
  expect(reports[0]).toMatchObject({ transaction: 'render /account/confirm', tags: { digest: '77' } })
  expect(raw.join()).not.toContain(token)
  expect(raw.join()).not.toContain('nobody-somebody')
})

it('answers at once while Sentry does not', async () => {
  sentryAnswers('never')
  breakQueries()
  const start = performance.now()
  expect((await search('x')).status).toBe(500)
  expect(performance.now() - start).toBeLessThan(1000)
  await arrived(1)
})
