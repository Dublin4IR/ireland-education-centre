import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { api, fakeMail, newEmail, settle, signUpBody, waiting } from './accounts.helpers'
import { payloadInstance } from './helpers'
import { quoteBody, signupBody } from './leads.helpers'

vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

// What people write (a student account, a quote request, a notify-me sign-up, and everything else a student or company
// owns) is not shown by the public pages, so it must not make every cached page cold (src/db/siteVersion.ts).
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
const version = async () => Number((await payload.db.pool.query('SELECT n FROM site_version WHERE id = 1')).rows[0]?.n ?? 0)

describe('rows people write do not raise the site version', () => {
  it('a quote request, a notify-me sign-up and a new account', async () => {
    const mail = fakeMail(payload)
    const before = await version()
    expect((await api('POST', '/quote-requests/submit', quoteBody())).status).toBe(200)
    expect((await api('POST', '/signups/subscribe', signupBody())).status).toBe(200)
    expect((await api('POST', '/accounts/sign-up', signUpBody(newEmail()))).status).toBe(200)
    await settle()
    expect(mail.length).toBeGreaterThan(0)
    expect(await version()).toBe(before)
  })

  it('no table of the other features has the trigger, and the public loaders read none of them', async () => {
    const theirs = ['accounts', 'saved_items', 'applications', 'application_events', 'consultation_slots', 'messages', 'quote_requests', 'signups']
    const { rows } = await payload.db.pool.query(`SELECT tgrelid::regclass::text AS t FROM pg_trigger WHERE tgname LIKE 'site_version\\_%'`)
    for (const t of theirs) expect(rows.map((r) => r.t), t).not.toContain(t)
    const { readFileSync } = await import('node:fs')
    const code = ['src/site/data.ts', 'src/site/search.ts', 'src/site/go.ts'].map((f) => readFileSync(f, 'utf8')).join('\n')
    for (const t of theirs) expect(code, `${t} is read by a public loader`).not.toMatch(new RegExp(`['"\`\\s]${t.replaceAll('_', '[-_]')}['"\`\\s]`))
  })
})
