import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { statements } from './connections.helpers'
import { newStaff, payloadInstance } from './helpers'
import { code, SECRET } from './http'
import { anyAddress } from './signIn.helpers'
import { enrolled, enter, session, wrongCode } from './totp.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: () => undefined })) // no emails here

// What one 2-step code asks of the database, with 5,000 counters in the table: statements sent (BEGIN and COMMIT included) and
// 8 kB pages of all of them together, from Postgres's own count (pg_stat_statements).
// Measured on 28 Dec 2026, before a code worked only once and before the limit per address: right 6 statements and 18 pages,
// setup 18 and 49, wrong 5 and 14, a request with the pass 4 and 12, a refresh 11 and 46. The budgets leave room for counting
// the address, remembering the code and giving the try back, one statement each, and one more. A refused code only counts the
// address. The pass is checked in every staff request, so there and in a refresh not one statement more.
const BUDGETS = {
  right: { statements: 10, pages: 110 },
  setup: { statements: 22, pages: 160 },
  wrong: { statements: 7, pages: 70 },
  refused: { statements: 4, pages: 35 },
  me: { statements: 4, pages: 25 },
  refresh: { statements: 11, pages: 100 },
}

let payload: Payload
const q = async (text: string) => (await payload.db.pool.query(text)).rows
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  await q('CREATE SCHEMA perf')
  await q('CREATE EXTENSION pg_stat_statements SCHEMA perf')
  // A used code is read again for 10 minutes, and a setup locks every active Admin: what earlier files leave of both costs pages.
  await q('TRUNCATE form_rate, users CASCADE')
  await q(`INSERT INTO form_rate SELECT 'perf-' || md5(g::text), date_trunc('hour', now()), 1 FROM generate_series(1, 5000) g`)
  await q('VACUUM ANALYZE form_rate')
  // Earlier files leave dead rows and half-old statistics in these two: the same 4 statements of `me` read 12 pages or 40.
  await q('VACUUM (FULL, ANALYZE) users, users_sessions')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await q('DROP SCHEMA perf CASCADE')
  await q(`DELETE FROM form_rate WHERE key_hash LIKE 'perf-%'`)
  await q('VACUUM (FULL, ANALYZE) form_rate') // or the next file reads the space of 5,000 deleted rows
  await payload.destroy()
})

const pagesSoFar = async () =>
  Number((await q(`SELECT coalesce(sum(shared_blks_hit + shared_blks_read), 0) AS n FROM perf.pg_stat_statements
                   WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND query NOT LIKE '%pg_stat_statements%'`))[0].n)
const measure = async (run: () => Promise<{ status: number; body: { ok?: boolean } }>) => {
  const before = await pagesSoFar()
  let answer = { status: 0, body: {} as { ok?: boolean } }
  const sent = await statements(payload, async () => (answer = await run()))
  return { status: answer.status, ok: answer.body?.ok, statements: sent, pages: (await pagesSoFar()) - before }
}

it('a right code, a wrong one, a refused one, a setup, and any request with the pass stay within their budgets', async () => {
  const { email } = await enrolled(payload)
  const [browser, fresh, ip] = [await session(email), await session((await newStaff(payload, 'editor')).email), anyAddress()]
  await enter(browser, wrongCode()) // the first code of a person also makes their row of tries
  const seen = {
    wrong: await measure(() => enter(browser, wrongCode(), { ip })),
    right: await measure(() => enter(browser, code(), { ip })),
    me: await measure(() => browser.send('GET', '/users/me')),
    refresh: await measure(() => browser.send('POST', '/users/refresh-token')),
    setup: await measure(() => enter(fresh, code(), { path: '/setup-totp', more: { secret: SECRET } })),
    refused: { status: 0, ok: false as boolean | undefined, statements: 0, pages: 0 },
  }
  for (let i = 0; i < 9; i++) await enter(browser, wrongCode(), { ip }) // 10 with the one above
  seen.refused = await measure(() => enter(browser, wrongCode(), { ip }))
  const label = JSON.stringify(seen)
  for (const [what, budget] of Object.entries(BUDGETS)) {
    const { statements: sent, pages } = seen[what as keyof typeof BUDGETS]
    expect(sent, `${what}, statements: ${label}`).toBeLessThanOrEqual(budget.statements)
    expect(pages, `${what}, pages: ${label}`).toBeLessThanOrEqual(budget.pages)
  }
  expect([seen.right.ok, seen.setup.ok, seen.wrong.ok, seen.me.status, seen.refresh.status]).toEqual([true, true, false, 200, 200])
  expect(seen.refused.status, 'over the limit').toBe(429)
})

// L6: the tries of one person are found by an index among 100,000 counters, not by reading them all. What an unlock, a reset and a new
// password read more than with an empty table is counted, so other costs of the three do not matter.
it('clearing the tries of one person among 100,000 counters reads few pages', async () => {
  const boss = await staffBrowser(payload, 'admin')
  const ways = {
    unlock: ({ email }: { email: string }) => boss.send('POST', '/users/unlock', { email }),
    reset: ({ id }: { id: string }) => boss.send('POST', `/users/${id}/reset-2fa`),
    password: ({ id }: { id: string }) => boss.send('PATCH', `/users/${id}`, { password: 'another-fake-password-2' }),
  }
  const round = async () => {
    const pages: Record<string, number> = {}
    for (const [name, run] of Object.entries(ways)) {
      const p = await enrolled(payload)
      const seen = await measure(() => run(p) as Promise<{ status: number; body: { ok?: boolean } }>)
      expect(seen.status, name).toBe(200)
      pages[name] = seen.pages
    }
    return pages
  }
  await round() // the first of all may do more
  const small = await round()
  await q(`INSERT INTO form_rate SELECT 'perf-' || md5('b' || g::text) || md5(g::text), date_trunc('hour', now()), 1 FROM generate_series(1, 100000) g`)
  await q('VACUUM ANALYZE form_rate')
  const large = await round()
  for (const name of Object.keys(ways)) expect(large[name] - small[name], `${name}: ${JSON.stringify({ small, large })}`).toBeLessThanOrEqual(40)
})
