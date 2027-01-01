import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { sql } from '@payloadcms/db-postgres'
import type { EmailAdapter, Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { api, newAccount, newEmail as madeUp, PASSWORD, settle, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newQuote, q } from './companies.helpers'
import { newStaff, payloadInstance } from './helpers'
import { quoteBody } from './leads.helpers'
import { Browser } from './http'
import { hashToken } from '../src/companies/data'
import { mail, mailNow } from '../src/email/mail'
import { MailRefused, resend } from '../src/email/resend'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// A waiting email keeps only its kind and record ids; the row is read again when it is sent. The service is a fake one.
let payload: Payload, sales: Browser, url = '', mode: 'ok' | 'hang' | 'quota' | 'down' | 'bad' | 'key' | 'nokey' | 'sender' = 'ok', console_: { email: unknown; sendEmail: unknown }
type Got = { mode: string; key?: string; to: string | string[]; html: string }
const got: Got[] = []
const server = createServer((req, res) => {
  let b = ''; req.on('data', (d) => (b += d)).on('end', () => {
    got.push({ mode, key: req.headers['idempotency-key'] as string, ...JSON.parse(b) })
    if (mode === 'hang') return
    const no = (s: number, name: string, message = 'x') => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify({ statusCode: s, name, message })) }
    if (mode === 'quota') return no(429, 'daily_quota_exceeded')
    if (mode === 'down') return no(500, 'internal_server_error')
    if (mode === 'bad') return no(422, 'validation_error', 'Invalid `to` field.')
    if (mode === 'key') return no(401, 'validation_error')
    if (mode === 'sender') return no(422, 'validation_error', 'Invalid `from` field.')
    if (mode === 'nokey') return no(400, 'validation_error', 'API key is invalid')
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"id":"1"}')
  })
})
// Not newEmail(): the adapter sends nothing to @test.invalid (E7). The service is a fake on this computer.
const newEmail = () => `t-${crypto.randomUUID()}@mail.example.ie`
const use = (a: { email: unknown; sendEmail: unknown }) => { payload.email = a.email as never; payload.sendEmail = a.sendEmail as never }
let on: { email: unknown; sendEmail: unknown }
beforeAll(async () => {
  vi.stubEnv('CRON_SECRET', 'a-long-enough-secret')
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  payload = await payloadInstance(); payload.logger.level = 'silent'
  console_ = { email: payload.email, sendEmail: payload.sendEmail }
  const adapter = (resend({ apiKey: 'fake', from: 'info@mail.example.ie', url, wait: 400 }) as EmailAdapter)({ payload }); on = { email: adapter, sendEmail: adapter.sendEmail }
  sales = await staffBrowser(payload, 'sales')
})
beforeEach(async () => { use(on); mode = 'ok'; got.length = 0; waiting.length = 0; await q(payload, `DELETE FROM payload_jobs`); await q(payload, 'DELETE FROM form_rate') })
afterAll(async () => { vi.unstubAllEnvs(); server.closeAllConnections(); server.close(); await payload.destroy() })
const jobs = () => q(payload, `SELECT id, input, wait_until, processing FROM payload_jobs WHERE task_slug = 'send-email'`)
const due = () => q(payload, `UPDATE payload_jobs SET wait_until = now() - interval '1 minute' WHERE task_slug = 'send-email'`)
const invite = async (email = newEmail()) => { const quote = await newQuote(payload, { companyName: `Firm ${crypto.randomUUID()}`, email }); const res = await sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id }); await settle(); return { ...quote, res, member: res.body.member as string } }
const link = (g: Got) => /token=([^"&]+)/.exec(g.html)?.[1]

it('1 daily limit: waits until after midnight UTC, holds no address and no link, then goes out with the same link and key, and the link works', async () => {
  mode = 'quota'; const { email, res } = await invite(); expect(res.status).toBe(200)
  const [job] = await jobs(); expect(JSON.stringify(job.input)).not.toMatch(/@|token|http/); console.log('WHAT WAITS', JSON.stringify(job.input))
  const at = new Date(job.wait_until); expect([at.getUTCHours(), at.getUTCMinutes()]).toEqual([0, 5])
  await payload.jobs.run(); expect(got).toHaveLength(1)
  await due(); mode = 'ok'; await payload.jobs.run()
  expect(got.map((g) => g.to)).toEqual([[email], [email]]); expect(link(got[0])).toBe(link(got[1])); expect(got[0].key).toBe(got[1].key); expect(await jobs()).toEqual([])
  const joined = await new Browser().send('POST', '/company-members/accept', { token: link(got[1]), name: 'Sam', password: 'a long enough password' }); expect(joined.status, JSON.stringify(joined.body)).toBe(200)
})
it.each(['key', 'nokey', 'sender'] as const)('2 our side is wrong (%s): loses nothing, the invite waits and goes out once that is right', async (wrong) => {
  const error = vi.spyOn(payload.logger, 'error'); mode = wrong; const { email } = await invite(); expect(await jobs()).toHaveLength(1)
  for (let n = 0; n < 5; n++) { await due(); await payload.jobs.run() }
  expect(JSON.stringify(error.mock.calls).match(/refuses this site/g)).toHaveLength(1); vi.restoreAllMocks()
  expect(await jobs()).toHaveLength(1); await due(); mode = 'ok'; await payload.jobs.run(); expect(got.at(-1)).toMatchObject({ mode: 'ok', to: [email] }); expect(await jobs()).toEqual([])
})
it('3 withdrawn meanwhile, or the account deleted: nothing goes out and nothing stays', async () => {
  mode = 'down'; const { member } = await invite(); const email = newEmail(); const { id } = await newAccount(payload, { email }) as { id: string }
  await api('POST', '/accounts/forgot-password', { email }); await settle(); expect(await jobs()).toHaveLength(2)
  expect((await sales.send('POST', '/company-members/remove', { member })).status).toBe(200); await q(payload, 'DELETE FROM accounts WHERE id = $1', [id])
  got.length = 0; mode = 'ok'; await due(); await payload.jobs.run(); expect(got).toEqual([]); expect(await jobs()).toEqual([])
})
it('4 the key is taken out: it goes on waiting, and no address gets into the log', async () => {
  mode = 'down'; const { email } = await invite(); use(console_); const info = vi.spyOn(payload.logger, 'info'); const error = vi.spyOn(payload.logger, 'error')
  await due(); await payload.jobs.run(); expect(await jobs()).toHaveLength(1); expect(JSON.stringify([info.mock.calls, error.mock.calls])).not.toContain(email); vi.restoreAllMocks()
  use(on); mode = 'ok'; await due(); await payload.jobs.run(); expect(got.at(-1)).toMatchObject({ mode: 'ok', to: [email] })
})
it('4b a clear refusal, then no key: it waits the whole 48 hours, not only 23', async () => {
  mode = 'quota'; const { email } = await invite(); use(console_); const start = Date.now()
  await q(payload, `UPDATE company_members SET invite_expires_at = invite_expires_at WHERE invite_email = $1`, [email])
  for (const hours of [22, 30, 46]) { vi.spyOn(Date, 'now').mockReturnValue(start + hours * 3_600_000); await due(); await payload.jobs.run() }
  vi.restoreAllMocks(); expect(await jobs()).toHaveLength(1)
})
it('5 an address the service refuses is given up at once', async () => { mode = 'bad'; await invite(); expect(await jobs()).toEqual([]) })
it('6 the email cannot even be kept (no migration yet): Sales gets an answer, the invite stands', async () => {
  mode = 'down'; const spy = vi.spyOn(payload.jobs, 'queue').mockRejectedValue(new Error('invalid input value for enum')); const { res } = await invite(); spy.mockRestore()
  expect(res.status).toBe(200); expect(res.body.message).not.toMatch(/was sent|on its way/)
})
it('7 twelve emails are due: a night job still runs in its own call', async () => {
  mode = 'down'; for (let n = 0; n < 12; n++) await invite(); await due()
  const res = await new Browser().fetch('POST', '/jobs/clear-old-logs', undefined, { authorization: 'Bearer a-long-enough-secret' }); console.log('NIGHT JOB', res.status)
  expect(res.status).toBe(200)
})
it('8 the claim of a job stamps updated_at, so a run that died can be told from one that works', async () => {
  mode = 'hang'; await invite(); await q(payload, `UPDATE payload_jobs SET wait_until = now() - interval '1 minute', updated_at = now() - interval '2 hours' WHERE task_slug = 'send-email'`)
  const run = payload.jobs.run(); await new Promise((ok) => setTimeout(ok, 200))
  const [mid] = await q(payload, `SELECT processing, updated_at > now() - interval '1 minute' AS stamped FROM payload_jobs WHERE task_slug = 'send-email' AND processing`); console.log('WHILE RUNNING', JSON.stringify(mid)); await run
  expect(mid).toEqual({ processing: true, stamped: true })
})
const night = () => new Browser().fetch('POST', '/jobs/clear-old-logs', undefined, { authorization: 'Bearer a-long-enough-secret' })
it('9 a run that was killed: its email is free again after 10 minutes and goes out, one that still works is left alone', async () => {
  mode = 'down'; const { email } = await invite(); mode = 'ok'
  await q(payload, `UPDATE payload_jobs SET processing = true, wait_until = now() - interval '1 minute', updated_at = now() - interval '9 minutes'`)
  await night(); await payload.jobs.run(); expect((await jobs())[0].processing).toBe(true)
  await q(payload, `UPDATE payload_jobs SET updated_at = now() - interval '11 minutes'`)
  expect((await night()).status).toBe(200); await payload.jobs.run(); expect(got.at(-1)).toMatchObject({ mode: 'ok', to: [email] }); expect(await jobs()).toEqual([])
})
it('10 a name the list of the database does not know breaks no job', async () => {
  await q(payload, `UPDATE payload_jobs SET processing = false WHERE task_slug::text = 'a-name-nobody-knows'`)
  await expect(q(payload, `UPDATE payload_jobs SET processing = false WHERE task_slug = 'a-name-nobody-knows'`)).rejects.toThrow()
})
it('11 a made-up address never reaches the service: refused like a wrong one, and a list loses only these', async () => {
  const { res } = await invite(madeUp()); expect(res.status).toBe(200); expect(got).toEqual([]); expect(await jobs()).toEqual([])
  await payload.sendEmail({ to: ['demo-adviser@example.com', 'real@mail.example.ie', 'x@sub.example.org', 'y@notexample.com'], subject: 's', html: 'h' }); expect(got.map((g) => g.to)).toEqual([['real@mail.example.ie', 'y@notexample.com']])
})
it('12 "send a new link" while the first still waits: one email goes out, not two', async () => {
  mode = 'quota'; const { member } = await invite()
  for (let n = 0; n < 3; n++) expect((await sales.send('POST', '/company-members/resend', { member })).status).toBe(200)
  expect(await jobs()).toHaveLength(1); got.length = 0; mode = 'ok'; await due(); await payload.jobs.run(); expect(got).toHaveLength(1)
})
it('13 freeing killed emails fails: the night job runs all the same', async () => {
  const { drizzle } = payload.db; const execute = drizzle.execute.bind(drizzle)
  const once = vi.spyOn(drizzle, 'execute').mockImplementationOnce((() => execute(sql`SELECT 'x'::uuid`)) as never)
  expect((await night()).status).toBe(200); once.mockRestore()
})
it('14 kept before it is sent: while the first try runs, a copy already waits, due in 5 minutes, without address or link', async () => {
  mode = 'hang'; const running = invite(); await new Promise((ok) => setTimeout(ok, 250)); const [spare] = await jobs()
  expect(JSON.stringify(spare.input)).not.toMatch(/@|token|http/); const minutes = (new Date(spare.wait_until).getTime() - Date.now()) / 60_000; expect(minutes).toBeGreaterThan(4); expect(minutes).toBeLessThan(5.1)
  await running; expect(await jobs()).toHaveLength(1); const [first] = got
  mode = 'ok'; await due(); await payload.jobs.run(); expect(got.at(-1)!.key).toBe(first.key); expect(await jobs()).toEqual([])
})
it('15 without a key "send a new link" does not throw the waiting one away', async () => {
  mode = 'down'; const { member, email } = await invite(); use(console_)
  expect((await sales.send('POST', '/company-members/resend', { member })).status).toBe(200); expect(await jobs()).toHaveLength(1)
  use(on); mode = 'ok'; await due(); await payload.jobs.run(); expect(got.at(-1)).toMatchObject({ mode: 'ok', to: [email] })
})
it('16 one try without an answer: never sent again after 23 hours, whatever the service said since', async () => {
  mode = 'hang'; await invite(); const start = Date.now(); mode = 'quota'; vi.spyOn(Date, 'now').mockReturnValue(start + 22.5 * 3_600_000)
  await due(); await payload.jobs.run(); vi.restoreAllMocks(); expect(await jobs()).toEqual([])
})
it('17 how many queries one email costs', async () => {
  const pg = (await import('pg')).default; const seen: string[] = []; const real = pg.Client.prototype.query
  const { member } = await invite(); await settle()
  pg.Client.prototype.query = function (this: unknown, ...a: unknown[]) { seen.push(String((a[0] as { text?: string })?.text ?? a[0]).trim().slice(0, 60)); return (real as never as (...x: unknown[]) => unknown).apply(this, a) } as never
  const { mail } = await import('../src/email/mail'); const answer = await mail(payload, 'invite', { id: member }); pg.Client.prototype.query = real
  expect(answer).toBe('sent'); expect(seen.length).toBeLessThanOrEqual(5)
})
it('18 "send a new link" while the queue is trying the old one: one waits afterwards, not two', async () => {
  mode = 'quota'; const { member } = await invite(); await due(); mode = 'hang'
  const run = payload.jobs.run(); await new Promise((ok) => setTimeout(ok, 150)); mode = 'quota'
  expect((await sales.send('POST', '/company-members/resend', { member })).status).toBe(200); await run
  expect(await jobs()).toHaveLength(1)
})
it('19 the queue cannot keep the next try: one line in the log, without an address, and the job itself does not fail', async () => {
  mode = 'down'; const { email } = await invite(); await due()
  const error = vi.spyOn(payload.logger, 'error'); const spy = vi.spyOn(payload.jobs, 'queue').mockRejectedValue(new Error('no')); await payload.jobs.run(); spy.mockRestore()
  const said = JSON.stringify(error.mock.calls); vi.restoreAllMocks(); expect(said).toContain('could not be kept'); expect(said).not.toContain(email); expect(await jobs()).toEqual([])
})
const later_ = async () => { mode = 'ok'; got.length = 0; await due(); await payload.jobs.run(); return got.flatMap((g) => g.to).sort() }
const student = async () => { const email = newEmail(); await newAccount(payload, { email }); const b = new Browser(); await b.send('POST', '/accounts/login', { email, password: PASSWORD }); return { email, b, id: (await q(payload, 'SELECT id FROM accounts WHERE email = $1', [email]))[0].id as string } }

it('20 five presses at the same moment at the limit: one waits', async () => {
  mode = 'quota'; const { member } = await invite(); await Promise.all(Array.from({ length: 5 }, () => sales.send('POST', '/company-members/resend', { member })))
  expect(await jobs()).toHaveLength(1)
})
it('21 a message to two Advisers while the service refuses: both hear of it later, and nobody once it was read', async () => {
  await q(payload, `BEGIN; SET LOCAL iec.staff_change = 'on'; UPDATE users SET deactivated_at = now() WHERE role = 'adviser'; COMMIT`); const two = [newEmail(), newEmail()]
  for (const email of two) await payload.update({ collection: 'users', id: (await newStaff(payload, 'adviser')).id, data: { email } })
  const { b, id } = await student(); mode = 'down'
  expect((await b.send('POST', '/messages/send', { body: 'Hello' })).status).toBe(200); await settle(); expect(await jobs()).toHaveLength(2)
  expect(await later_()).toEqual([...two].sort())
  await q(payload, 'UPDATE messages SET read_at = now() WHERE student_id = $1', [id]); mode = 'down'
  await b.send('POST', '/messages/send', { body: 'Again' }); await settle(); await q(payload, 'UPDATE messages SET read_at = now() WHERE student_id = $1', [id]); expect(await later_()).toEqual([])
})
it('22 staff: a refused reset waits, its link works later; 5 an hour to one mailbox from many places', async () => {
  const email = newEmail(); await payload.update({ collection: 'users', id: (await newStaff(payload, 'editor')).id, data: { email } }); mode = 'down'
  const ask = async (n: number) => { await q(payload, `UPDATE users SET reset_password_requested_at = NULL WHERE email = $1`, [email]); const r = await api('POST', '/users/forgot-password', { email }, { ip: `10.77.0.${n}` }); await settle(); return r.status }
  expect(await ask(1)).toBe(200); expect(await later_()).toEqual([email]); const token = /reset\/([0-9a-f]+)/.exec(got[0].html)![1]
  expect((await api('POST', '/users/reset-password', { token, password: 'another-password-2' })).status).toBe(200)
  got.length = 0; for (let n = 2; n < 9; n++) expect(await ask(n)).toBe(200); expect(got).toHaveLength(4)
})
it('23 the link to a new address is the same when it is sent later, and works once the old address was told', async () => {
  const { email, b } = await student(); const next = newEmail(); mode = 'down'
  expect((await b.send('POST', '/accounts/change-email', { email: next, currentPassword: PASSWORD })).status).toBe(200); await settle(); expect(await jobs()).toHaveLength(2)
  expect(JSON.stringify(await jobs())).not.toMatch(/@/); expect(await later_()).toEqual([email, next].sort())
  const token = link(got.find((g) => g.to === next || g.to.includes(next))!)
  expect((await b.send('POST', '/accounts/confirm-email-change', { token, password: PASSWORD })).status).toBe(200)
})
it('24 many quotes: every one is kept, Sales gets at most 3 alerts an hour, and at the limit one waits', async () => {
  vi.stubEnv('SALES_ALERT_EMAIL', 'sales@mail.example.ie'); const count = async () => (await q(payload, 'SELECT count(*)::int AS n FROM quote_requests'))[0].n; const before = await count()
  mode = 'quota'; for (let n = 1; n < 6; n++) expect((await api('POST', '/quote-requests/submit', quoteBody(), { ip: `10.78.0.${n}` })).status).toBe(200)
  await settle(); expect(await count()).toBe(before + 5); expect(got).toHaveLength(3); expect(await jobs()).toHaveLength(1)
})
it('25 an email whose row is gone: tried three times with one key, then one line without the address', async () => {
  const error = vi.spyOn(payload.logger, 'error'); const to = newEmail(); mode = 'down'
  await mailNow(payload, { to, subject: 'x', html: 'x' }, [0, 1, 1]); expect(got).toHaveLength(3); expect(new Set(got.map((g) => g.key)).size).toBe(1)
  expect(error).toHaveBeenCalledTimes(1); expect(JSON.stringify(error.mock.calls)).not.toContain(to); error.mockClear(); got.length = 0
  const sent = mailNow(payload, { to, subject: 'x', html: 'x' }, [0, 60, 1]); setTimeout(() => (mode = 'ok'), 30); await sent; expect(got).toHaveLength(2); expect(error).not.toHaveBeenCalled(); vi.restoreAllMocks()
})
it('26 five invites an hour from one company to one address; the sixth is refused and changes nothing, another address still works', async () => {
  const { member } = await invite(); for (let n = 0; n < 4; n++) expect((await sales.send('POST', '/company-members/resend', { member })).status).toBe(200)
  const row = () => q(payload, 'SELECT invite_token_hash, invite_expires_at FROM company_members WHERE id = $1', [member]); const before = await row()
  expect((await sales.send('POST', '/company-members/resend', { member })).status).toBe(409); expect(await row()).toEqual(before); expect(got).toHaveLength(5)
  await invite(); expect(got).toHaveLength(6)
})
it('27 nobody starts the sending job by its address, also not the schedule', async () => {
  expect((await api('POST', '/jobs/send-email', undefined, { headers: { authorization: 'Bearer a-long-enough-secret' } })).status).toBe(404); expect(await jobs()).toEqual([])
})
it('28 "send a new link" goes out while the queue still tries the old one: that one is not sent again later', async () => {
  mode = 'quota'; const { member } = await invite(); await due(); mode = 'hang'
  const run = payload.jobs.run(); await new Promise((ok) => setTimeout(ok, 150)); mode = 'ok'
  expect((await sales.send('POST', '/company-members/resend', { member })).status).toBe(200); await run
  expect(await jobs()).toEqual([])
})
it('29 a change of address that is over: the old address hears nothing of it any more', async () => {
  const { id, b } = await student(); mode = 'quota'
  await b.send('POST', '/accounts/change-email', { email: newEmail(), currentPassword: PASSWORD }); await settle(); expect(await jobs()).toHaveLength(1)
  await q(payload, `UPDATE accounts SET pending_email_expires_at = now() - interval '1 minute' WHERE id = $1`, [id]); expect(await later_()).toEqual([])
})
const lines = async (work: () => Promise<unknown>) => { const error = vi.spyOn(payload.logger, 'error'); await work(); const said = JSON.stringify(error.mock.calls); vi.restoreAllMocks(); return said }
it('30 a link that ran out while its email waited: nothing goes out, and one line says so without the address', async () => {
  const { email, id } = await student(); mode = 'down'; await api('POST', '/accounts/forgot-password', { email }); await settle(); expect(await jobs()).toHaveLength(1)
  await q(payload, `UPDATE accounts SET reset_password_expiration = now() - interval '1 minute' WHERE id = $1`, [id])
  const said = await lines(async () => expect(await later_()).toEqual([])); expect(said).toContain('an email was given up'); expect(said).not.toContain(email); expect(await jobs()).toEqual([])
})
it('31 the schedule stood still: an email that may have arrived is not sent after 23 hours, also when the service works again', async () => {
  mode = 'hang'; await invite(); got.length = 0; mode = 'ok'; await due(); vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 23.5 * 3_600_000)
  await payload.jobs.run(); vi.restoreAllMocks(); expect(got).toEqual([]); expect(await jobs()).toEqual([])
})
it('32 a failed job that only lies there holds up no change of address', async () => {
  const { b } = await student(); const next = newEmail(); mode = 'down'
  await b.send('POST', '/accounts/change-email', { email: next, currentPassword: PASSWORD }); await settle()
  await q(payload, `UPDATE payload_jobs SET has_error = true WHERE input -> 'kept' ->> 'kind' = 'emailChangeAsked'`); expect(await later_()).toEqual([next])
  expect((await b.send('POST', '/accounts/confirm-email-change', { token: link(got[0]), password: PASSWORD })).status).toBe(200)
})
it('33 the key dies while an email waits for the next day: one line says that the service refuses us, not none and not one for each try', async () => {
  mode = 'quota'; await invite(); mode = 'key'
  const said = await lines(async () => { for (let n = 0; n < 3; n++) { await due(); await payload.jobs.run() } }); expect(said.match(/refuses this site/g)).toHaveLength(1)
})
it('34 a wrong password sends nothing, so it does not count towards the 5 changes of address an hour', async () => {
  const { b } = await student(); const ask = async (currentPassword: string) => (await b.send('POST', '/accounts/change-email', { email: newEmail(), currentPassword })).status
  for (let n = 0; n < 5; n++) expect(await ask('not my password at all')).toBe(400)
  for (let n = 0; n < 5; n++) expect(await ask(PASSWORD)).toBe(200)
  expect(await ask(PASSWORD)).toBe(429)
})
it('35 eight presses at once on a new quote: five go out, and the refused ones leave the link as it is', async () => {
  for (let n = 0; n < 8; n++) { // the order in which they arrive decides, so more than once
    got.length = 0; const quote = await newQuote(payload, { companyName: `Firm ${crypto.randomUUID()}`, email: newEmail() })
    const all = await Promise.all(Array.from({ length: 8 }, () => sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id })))
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 409, 409, 409])
    const [row] = await q(payload, 'SELECT invite_token_hash AS hash FROM company_members WHERE company_id = $1', [all.find((r) => r.status === 200)!.body.company]); expect(got.map((g) => hashToken(link(g)!))).toContain(row.hash)
  }
})
it('36 what Sales reads after an invite is what happened', async () => {
  const said = async (how: typeof mode) => { mode = how; const { email, res } = await invite(); return (res.body.message as string).replace(email, 'X') }
  expect(await said('ok')).toBe('The invite was sent to X. The link works for 7 days.')
  expect(await said('down')).toBe('The email service did not take the invite yet. We try again by ourselves.')
  expect(await said('bad')).toBe('The invite could not be sent to X. Check the address, then send it again.')
  use(console_); expect(await said('ok')).toBe('Nothing was sent: this site cannot send emails yet.')
})

// D5: an invite whose email was given up says so (`invite_failed_at`).
const failedAt = async (member: string) => (await q(payload, 'SELECT invite_failed_at AS at FROM company_members WHERE id = $1', [member]))[0].at as Date | null
const again = (member: string) => sales.send('POST', '/company-members/resend', { member })
const failed = async () => { mode = 'bad'; const made = await invite(); expect(await failedAt(made.member)).not.toBeNull(); return made }
it('37 an invite the service refuses is marked at once; one that only waits is not, until a later try gives it up', async () => {
  await failed()
  mode = 'down'; const { member } = await invite(); expect(await failedAt(member)).toBeNull()
  await due(); mode = 'bad'; await payload.jobs.run(); expect(await failedAt(member)).not.toBeNull(); expect(await jobs()).toEqual([])
})
it('38 an invite that could not be kept for another try is marked, by the button and by the queue', async () => {
  const noQueue = async <T>(work: () => Promise<T>) => { const spy = vi.spyOn(payload.jobs, 'queue').mockRejectedValue(new Error('x')); const done = await work(); spy.mockRestore(); return done }
  mode = 'down'; expect(await failedAt((await noQueue(invite)).member)).not.toBeNull()
  const { member } = await invite(); await due(); expect(await failedAt(member)).toBeNull(); await noQueue(() => payload.jobs.run()); expect(await failedAt(member)).not.toBeNull()
})
it('39 a new link, a new invite and joining each clear it', async () => {
  const one = await failed(); mode = 'down'; expect((await again(one.member)).status).toBe(200); expect(await failedAt(one.member)).toBeNull()
  const two = await failed(); mode = 'down'; expect((await sales.send('POST', '/company-members/invite-from-quote', { quote: two.id })).status).toBe(200); expect(await failedAt(two.member)).toBeNull()
  await due(); mode = 'ok'; got.length = 0; await payload.jobs.run()
  await q(payload, 'UPDATE company_members SET invite_failed_at = now() WHERE id = $1', [two.member]); const token = link(got.find((g) => String(g.to) === two.email)!)
  expect((await new Browser().send('POST', '/company-members/accept', { token, name: 'Sam', password: PASSWORD })).status).toBe(200); expect(await failedAt(two.member)).toBeNull()
})
it('40 an older email that is given up never marks a newer link: not when it read the old one, nor when it read the new one', async () => {
  const { member } = await invite(); const real = payload.sendEmail
  payload.sendEmail = (async () => { await q(payload, `UPDATE company_members SET invite_expires_at = invite_expires_at + interval '1 minute' WHERE id = $1`, [member]); throw new MailRefused(422, 'validation_error', true) }) as never
  expect(await mail(payload, 'invite', { id: member })).toBe('lost'); payload.sendEmail = real; expect(await failedAt(member)).toBeNull()
  // Between the new link and its own email: the old one is tried, reads the new link, and is refused.
  mode = 'down'; const two = await invite(); const [{ input }] = await jobs(); await again(two.member); await q(payload, 'DELETE FROM payload_jobs')
  await payload.jobs.queue({ task: 'send-email', input: input as never }); mode = 'bad'; got.length = 0; await payload.jobs.run()
  expect(got).toHaveLength(1); expect(await failedAt(two.member)).toBeNull()
})
it('41 an email that a newer one replaced, one with nothing to say and one that was never tried mark nothing', async () => {
  mode = 'down'; const { member } = await invite(); await due(); await q(payload, `UPDATE payload_jobs SET input = jsonb_set(input, '{kept,over}', 'true')`); mode = 'bad'; await payload.jobs.run(); expect(await failedAt(member)).toBeNull()
  expect(await mail(payload, 'invite', { id: crypto.randomUUID() })).toBe('lost')
  use(console_); const { member: off } = await invite(); expect(await failedAt(off)).toBeNull()
})
it('42 an invite that ran out while its email waited is marked too', async () => {
  mode = 'down'; const { member } = await invite(); await q(payload, `UPDATE company_members SET invite_expires_at = now() - interval '1 minute' WHERE id = $1`, [member])
  expect(await later_()).toEqual([]); expect(await jobs()).toEqual([]); expect(await failedAt(member)).not.toBeNull()
})
it('42 the database refuses the mark: Sales gets the same answer, and the invite stands', async () => {
  const { member, email } = await invite(); mode = 'bad'
  const execute = payload.db.drizzle.execute.bind(payload.db.drizzle); let refused = 0
  const spy = vi.spyOn(payload.db.drizzle, 'execute').mockImplementation(((query: { queryChunks?: unknown[] }) => (JSON.stringify(query.queryChunks ?? '').includes('SET invite_failed_at') ? (refused++, Promise.reject(new Error('x'))) : execute(query as never))) as never)
  const res = await again(member); spy.mockRestore()
  expect([res.status, res.body.message, refused]).toEqual([200, `The invite could not be sent to ${email}. Check the address, then send it again. The old link no longer works.`, 1])
})
