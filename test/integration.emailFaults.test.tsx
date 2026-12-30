import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, fakeMail, newAccount, newEmail, PASSWORD, settle, signUpBody, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { linkFor, newQuote, q } from './companies.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// What went wrong before every email went through src/email/mail.ts, one test for each fault.
let payload: Payload
let mail: ReturnType<typeof fakeMail>
let sales: Browser
const provider = (send: (m: { to: string }) => Promise<unknown>) => { (payload.email as { name: string }).name = 'fake'; payload.email.sendEmail = send as never; payload.sendEmail = send as never }
const over = async () => { throw Object.assign(new Error('Error sending email: 429 daily_quota_exceeded'), { status: 429 }) }
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  payload = await payloadInstance(); mail = fakeMail(payload); payload.logger.level = 'silent'
  sales = await staffBrowser(payload, 'sales')
})
afterAll(async () => { vi.unstubAllEnvs(); await payload.destroy() })
beforeEach(async () => { mail = fakeMail(payload); (payload.email as { name: string }).name = 'fake'; // `console` means: this site has no email service
  waiting.length = 0; await q(payload, 'DELETE FROM form_rate') })
const accounts = async (email: string) => (await q(payload, 'SELECT id FROM accounts WHERE email = $1', [email])).length

describe('E: when the email service says no', () => {
  it('E-a sign-up at the daily limit: the account is still there', async () => {
    provider(over); const email = newEmail()
    expect((await api('POST', '/accounts/sign-up', signUpBody(email))).status).toBe(200)
    await settle()
    expect(await accounts(email)).toBe(1)
  })
  it('E-b sign-up while the email service is slow: no database transaction stays open for it', async () => {
    let open = -1
    provider(async () => { open = Number((await q(payload, `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'`))[0].n) })
    await api('POST', '/accounts/sign-up', signUpBody(newEmail())); await settle()
    expect(open).toBe(0)
  })
  it('E-c a password reset at the daily limit: the link that was made still counts', async () => {
    const email = newEmail(); await newAccount(payload, { email }); provider(over)
    await api('POST', '/accounts/forgot-password', { email }); await settle()
    expect((await q(payload, 'SELECT reset_password_token FROM accounts WHERE email = $1', [email]))[0].reset_password_token).not.toBeNull()
  })
  it('E-d an email that failed is kept somewhere to be sent again', async () => {
    provider(over); const before = Number((await q(payload, 'SELECT count(*)::int AS n FROM payload_jobs'))[0].n)
    const quote = await newQuote(payload); await sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id }); await settle()
    expect(Number((await q(payload, 'SELECT count(*)::int AS n FROM payload_jobs'))[0].n)).toBeGreaterThan(before)
  })
  it('E-e the answer to Sales does not say "on its way" when it failed', async () => {
    provider(over); const quote = await newQuote(payload)
    const res = await sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id }); await settle()
    expect(res.status).toBe(200); expect(JSON.stringify(res.body)).not.toMatch(/on its way/)
  })
  it('E-f one stranger address cannot be filled from many places: at most 5 an hour', async () => {
    const email = newEmail()
    for (let n = 0; n < 30; n++) await api('POST', '/accounts/sign-up', signUpBody(email))
    await settle()
    expect(mail.filter((m) => m.to === email).length).toBeLessThanOrEqual(5)
  })
  it('E-g one visitor sets off at most 10 emails an hour, over all public forms together', async () => {
    const ip = '10.9.8.7'
    for (let n = 0; n < 12; n++) {
      await api('POST', '/accounts/sign-up', signUpBody(newEmail()), { ip })
      await api('POST', '/signups/subscribe', { email: newEmail(), pillar: '5', isAdult: true }, { ip })
    }
    const known = newEmail(); await newAccount(payload, { email: known, _verified: false, _verificationToken: 'x'.repeat(40) })
    for (let n = 0; n < 12; n++) { await api('POST', '/accounts/resend-confirmation', { email: known }, { ip }); await api('POST', '/accounts/forgot-password', { email: known }, { ip }) }
    await settle(); console.log('EMAILS BY ONE VISITOR IN ONE HOUR', mail.length)
    expect(mail.length).toBeLessThanOrEqual(10)
  })
})

describe('controls: the same steps when the email service works', () => {
  it('guard for E-f: after five sign-ups by a stranger your own still counts, and the newest link in your mailbox works with your password', async () => {
    const email = newEmail(); for (let n = 0; n < 5; n++) await api('POST', '/accounts/sign-up', { ...signUpBody(email), password: 'the stranger chose this one' })
    await api('POST', '/accounts/sign-up', signUpBody(email)); await settle()
    const wrong = await api('POST', '/accounts/confirm', { token: linkFor(mail, email), password: 'the stranger chose this one' }); expect(wrong.status).toBe(400)
    expect((await api('POST', '/accounts/confirm', { token: linkFor(mail, email), password: PASSWORD })).status).toBe(200)
  })
  it('control E-a: the account is there and one email went out', async () => {
    const email = newEmail(); await api('POST', '/accounts/sign-up', signUpBody(email)); await settle()
    expect([await accounts(email), mail.length]).toEqual([1, 1])
  })
  it('control E-b: the same count is 0 for an email that is sent outside a transaction (address known already)', async () => {
    const email = newEmail(); await newAccount(payload, { email }); let open = -1
    provider(async () => { open = Number((await q(payload, `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'`))[0].n) })
    await api('POST', '/accounts/sign-up', signUpBody(email)); await settle(); expect(open).toBe(0)
  })
  it('E-h ten sign-ups while the email service takes 4 seconds: the site still answers within half a second', async () => {
    provider(() => new Promise((done) => setTimeout(done, 4000)))
    for (let n = 0; n < 10; n++) await api('POST', '/accounts/sign-up', signUpBody(newEmail()))
    const work = waiting.splice(0).map((w) => w()); await new Promise((r) => setTimeout(r, 1500))
    const t = performance.now(); await q(payload, 'SELECT 1'); const ms = Math.round(performance.now() - t)
    console.log('ONE SMALL QUERY WAITED MS', ms, 'POOL', (payload.db as never as { pool: { options: { max: number } } }).pool.options.max)
    await Promise.allSettled(work); expect(ms).toBeLessThan(500)
  }, 20000)
  it('E-i change of address: the link to the new address goes out also when the notice to the old one fails', async () => {
    const { email } = await newAccount(payload); const b = new Browser(); await b.send('POST', '/accounts/login', { email, password: PASSWORD })
    const to: string[] = []; const next = newEmail()
    provider(async (m) => { if (m.to === email) throw new Error('x'); to.push(m.to) })
    expect((await b.send('POST', '/accounts/change-email', { email: next, currentPassword: PASSWORD })).status).toBe(200); await settle()
    expect(to).toContain(next)
  })
  it('E-k change of address: it is not finished before the old address was told; then the same link works', async () => {
    const { email } = await newAccount(payload); const b = new Browser(); await b.send('POST', '/accounts/login', { email, password: PASSWORD })
    const got: typeof mail = []; const next = newEmail(); let down = true
    provider(async (m) => { if (down && m.to === email) throw new Error('x'); got.push(m as never) })
    await b.send('POST', '/accounts/change-email', { email: next, currentPassword: PASSWORD }); await settle()
    const confirm = async () => (await b.send('POST', '/accounts/confirm-email-change', { token: linkFor(got, next), password: PASSWORD })).status
    expect(await confirm()).toBe(409); down = false
    await payload.db.drizzle.execute(sql`UPDATE payload_jobs SET wait_until = now() - interval '1 minute' WHERE task_slug::text = 'send-email'`); await payload.jobs.run()
    expect(got.map((m) => m.to)).toContain(email); expect(await confirm()).toBe(200)
  })
  it('E-j change of address seven times in an hour: at most 5 emails to the new address, and the last link that came still works', async () => {
    const { email } = await newAccount(payload); const b = new Browser(); await b.send('POST', '/accounts/login', { email, password: PASSWORD }); const next = newEmail()
    const answers = []; for (let n = 0; n < 7; n++) { answers.push((await b.send('POST', '/accounts/change-email', { email: next, currentPassword: PASSWORD })).status); await settle() }
    expect(answers).toEqual([200, 200, 200, 200, 200, 429, 429]); expect(mail.filter((m) => m.to === next)).toHaveLength(5)
    expect((await b.send('POST', '/accounts/confirm-email-change', { token: linkFor(mail, next), password: PASSWORD })).status).toBe(200)
  })
})
