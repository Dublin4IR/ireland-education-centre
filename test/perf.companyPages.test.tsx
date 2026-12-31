import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { htmlOf, studentBrowser } from './accountPages.helpers'
import { q } from './companies.helpers'
import { payloadInstance } from './helpers'

// The settings page of a company admin reads who else is an admin (C5 of fix round 5): among 1,000 companies, in one
// of 50 people, the whole page is drawn in under 150 ms.

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }))

let payload: Payload
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(async () => {
  await q(payload, `DELETE FROM companies WHERE name LIKE 'Perf %'`)
  await q(payload, 'VACUUM (FULL, ANALYZE) companies')
  await q(payload, 'VACUUM (FULL, ANALYZE) company_members')
  vi.unstubAllEnvs()
  await payload.destroy()
})

it('the settings page of an admin', async () => {
  const me = await studentBrowser(payload, { kind: 'company', dateOfBirth: null })
  await q(payload, `INSERT INTO companies (name, trusted, blocked) SELECT 'Perf ' || n, false, false FROM generate_series(1, 1000) n`)
  await q(payload, `INSERT INTO company_members (company_id, invite_email, member_role, invite_token_hash, invite_expires_at)
    SELECT c.id, 'perf' || n || '@test.invalid', 'member', md5(c.id::text || n), now() + interval '1 day'
    FROM companies c, generate_series(1, CASE c.name WHEN 'Perf 1' THEN 50 ELSE 2 END) n WHERE c.name LIKE 'Perf %'`)
  await q(payload, `INSERT INTO company_members (company_id, account_id, member_role) SELECT id, $1, 'company_admin' FROM companies WHERE name = 'Perf 1'`, [me.id])
  await q(payload, 'ANALYZE company_members')
  expect(await htmlOf(me, '/account/company/settings')).toContain('Delete my account')
  const times: number[] = []
  for (let i = 0; i < 7; i++) {
    const from = performance.now()
    await htmlOf(me, '/account/company/settings')
    times.push(performance.now() - from)
  }
  const median = times.sort((a, b) => a - b)[3]
  console.log(`settings page, median of 7: ${median.toFixed(1)} ms`)
  expect(median).toBeLessThan(150)
})
