import config from '@payload-config'
import { handleEndpoints, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, fakeMail, newEmail, PASSWORD, settle, tokenIn, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newCompany, newQuote, q } from './companies.helpers'
import { atOnce } from './connections.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { form, ip, quoteBody, signupBody } from './leads.helpers'
import { endedOrWaiting, NEW, OFF } from './staffAccount.helpers'
import { quotesOf } from '../src/companies/data'
import { MailRefused } from '../src/email/resend'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let boss: Awaited<ReturnType<typeof staffBrowser>>
let sales: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1') // each browser has its own address
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  boss = await staffBrowser(payload, 'admin')
  sales = await staffBrowser(payload, 'sales')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(async () => {
  mail = fakeMail(payload)
  waiting.length = 0
  await q(payload, 'DELETE FROM form_rate')
  await q(payload, 'DELETE FROM payload_jobs')
})

describe('E8 a colleague is told what an Admin changed', () => {
  const patch = async (id: string, data: object, by: Browser = boss) => {
    const { status } = await by.send('PATCH', `/users/${id}`, data)
    await settle()
    return status
  }
  const jobs = () => q(payload, `SELECT input FROM payload_jobs WHERE task_slug = 'send-email'`)
  const laterOn = async () => {
    await q(payload, `UPDATE payload_jobs SET wait_until = now() - interval '1 minute'`)
    mail = fakeMail(payload)
    await payload.jobs.run()
    return mail.map((m) => m.to)
  }
  const down = () => {
    payload.sendEmail = (async () => { throw new MailRefused(500, 'internal_server_error') }) as never
  }

  it('a new password: one email that says so, and not the password', async () => {
    const { id, email } = await newStaff(payload, 'editor')
    expect(await patch(id, { password: NEW })).toBe(200)
    expect(mail.map((m) => m.to)).toEqual([email])
    expect(mail[0].html).toContain('your password')
    expect(mail[0].html).not.toMatch(/email address|2-step/)
    expect(mail[0].html).not.toContain(NEW)
  })

  it('a new address: the new one and the old one are told, and the old one does not read the new', async () => {
    const { id, email } = await newStaff(payload, 'editor')
    const next = newEmail()
    expect(await patch(id, { email: next })).toBe(200)
    expect(mail.map((m) => m.to).sort()).toEqual([email, next].sort())
    for (const { html } of mail) expect(html).toContain('your email address')
    expect(mail.find((m) => m.to === email)!.html).not.toContain(next)
  })

  it('a 2-step reset, which brings a new password: one email that names both', async () => {
    const { id, email } = await staffBrowser(payload, 'adviser')
    const { status, body } = await boss.send('POST', `/users/${id}/reset-2fa`)
    await settle()
    expect(status).toBe(200)
    expect(mail.map((m) => m.to)).toEqual([email])
    expect(mail[0].html).toMatch(/your password.*your 2-step login/)
    expect(mail[0].html).not.toContain(body.password)
  })

  it('an address and a password in one save: one email to each address', async () => {
    const { id, email } = await newStaff(payload, 'editor')
    const next = newEmail()
    expect(await patch(id, { email: next, password: NEW })).toBe(200)
    expect(mail.map((m) => m.to).sort()).toEqual([email, next].sort())
    for (const { html } of mail) expect(html).toMatch(/your email address.*your password/)
  })

  it('nothing for a name or a role, for what somebody changes on their own login, for a new person, and for switching somebody off', async () => {
    const me = await staffBrowser(payload, 'editor')
    expect(await patch(me.id, { name: 'My own name' }, me)).toBe(200)
    expect(await patch(me.id, { password: NEW, currentPassword: PASSWORD }, me)).toBe(200)
    const { id, email } = await newStaff(payload, 'editor')
    expect(await patch(id, { name: 'Another name', role: 'sales', email })).toBe(200) // the form always sends the address
    expect((await boss.send('POST', '/users', { name: 'New', role: 'editor', email: newEmail(), password: NEW })).status).toBe(201)
    await settle()
    expect(await patch(id, OFF)).toBe(200)
    expect(mail).toEqual([])
  })

  // Otherwise an Admin could switch somebody off, take over the login and switch it on again, and nobody would hear of it.
  it('switched off, and then a new password or a new address: told all the same, the old address too', async () => {
    const { id, email } = await newStaff(payload, 'editor')
    const next = newEmail()
    expect(await patch(id, OFF)).toBe(200)
    expect(await patch(id, { password: NEW })).toBe(200)
    expect(mail.map((m) => m.to)).toEqual([email])
    mail.length = 0
    expect(await patch(id, { email: next })).toBe(200)
    expect(mail.map((m) => m.to).sort()).toEqual([email, next].sort())
  })

  it('let back in with a new password: told', async () => {
    const { id, email } = await newStaff(payload, 'editor')
    await patch(id, OFF)
    expect(await patch(id, { deactivatedAt: null, password: NEW })).toBe(200)
    expect(mail.map((m) => m.to)).toEqual([email])
  })

  it('a save that the database refuses in the end: nobody is told', async () => {
    const [a, b] = [await newStaff(payload, 'editor'), await newStaff(payload, 'editor')]
    expect(await patch(a.id, { email: b.email, password: NEW })).toBe(400)
    expect(mail).toEqual([])
  })

  it('sent once the change is stored for good, with no transaction open for it', async () => {
    const { id } = await newStaff(payload, 'editor')
    const next = newEmail()
    const seen: unknown[] = []
    payload.sendEmail = (async () => {
      const [{ email }] = await q(payload, 'SELECT email FROM users WHERE id = $1', [id])
      const [{ n }] = await q(payload, `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'`)
      seen.push([email, n])
    }) as never
    expect(await patch(id, { email: next })).toBe(200)
    expect(seen).toEqual([[next, 0], [next, 0]])
  })

  it('refused by the service: it waits without an address or a name, and goes out later', async () => {
    const { id, email } = await newStaff(payload, 'editor')
    down()
    expect(await patch(id, { password: NEW })).toBe(200)
    const [job, ...more] = await jobs()
    expect(more).toEqual([])
    expect(job.input.kept).toMatchObject({ kind: 'staffChanged', ids: { id, what: 'password' } })
    expect(JSON.stringify(job.input)).not.toMatch(/@|editor/)
    expect(await laterOn()).toEqual([email])
    expect(mail[0].html).toContain('your password')
    expect(await jobs()).toEqual([])
  })

  it.each([
    ['switched off while it waited: it goes out all the same', (id: string) => patch(id, OFF), true],
    ['gone while it waited: nothing goes out and nothing stays', (id: string) => q(payload, 'DELETE FROM users WHERE id = $1', [id]), false],
  ])('%s', async (_, end, told) => {
    const { id, email } = await newStaff(payload, 'editor')
    down()
    expect(await patch(id, { password: NEW })).toBe(200)
    expect(await jobs()).toHaveLength(1)
    await end(id)
    expect(await laterOn()).toEqual(told ? [email] : [])
    expect(await jobs()).toEqual([])
  })
})

const GENERAL = 'We got your request. Someone will be in touch.'
const own = async (name: string) => newCompany(payload, mail, sales, { companyName: name })
const firm = () => `Firm ${crypto.randomUUID()}`
const linked = async (email: string) => (await q(payload, 'SELECT company_id FROM quote_requests WHERE email = $1 ORDER BY created_at DESC LIMIT 1', [email]))[0]?.company_id
const nameOf = async (company: string) => (await q(payload, 'SELECT name FROM companies WHERE id = $1', [company]))[0].name as string

describe('C7 a quote of a signed-in company admin', () => {
  // Sent with an address of its own, so that the row is found and never decides anything.
  const send = async (by: Browser, more: object = {}) => {
    const body = quoteBody(more)
    const res = await by.send('POST', '/quote-requests/submit', body)
    await settle()
    return { status: res.status, message: res.body.message, company: await linked(body.email) }
  }
  const today = { status: 200, message: GENERAL, company: null }

  it('of exactly one company belongs to it, whatever name and address are typed; the answer names the company, and its page lists the quote', async () => {
    const name = firm()
    const [c, other] = [await own(name), await own(firm())]
    const mine = { status: 200, message: `We got your request. You find it on the page of ${name}. Someone will be in touch.`, company: c.company }
    expect(await send(c.admin, { email: c.admin.email })).toEqual(mine)
    expect(await send(c.admin, { companyName: await nameOf(other.company) })).toEqual(mine)
    expect(await quotesOf(payload.db.drizzle, c.company)).toHaveLength(3) // with the first one, from which the company was made
    expect(await quotesOf(payload.db.drizzle, other.company)).toHaveLength(1)
  })

  it('without JavaScript: linked too, and the page says the general words', async () => {
    const c = await own(firm())
    const body = quoteBody()
    const headers = c.admin.headers({ 'content-type': 'application/x-www-form-urlencoded', 'x-vercel-forwarded-for': c.admin.address })
    const request = new Request('http://localhost/api/quote-requests/submit', { method: 'POST', headers, body: new URLSearchParams({ ...body, teamSize: '5' }).toString() })
    const res = await c.admin.visit(() => handleEndpoints({ config, request }))
    expect([res.status, res.headers.get('location')]).toEqual([303, '/corporate/quote?done=1'])
    expect(await linked(body.email)).toBe(c.company)
  })

  it('a plain member: as today', async () => {
    expect(await send((await own(firm())).member)).toEqual(today)
  })

  it.each(['company_admin', 'member'])('admin of one company and %s of another: as today', async (role) => {
    const [c, other] = [await own(firm()), await own(firm())]
    await q(payload, `INSERT INTO company_members (company_id, account_id, member_role) VALUES ($1, $2, $3)`, [other.company, c.admin.id, role])
    expect(await send(c.admin)).toEqual(today)
  })

  it('an invite to a second company that still waits does not count', async () => {
    const [c, other] = [await own(firm()), await own(firm())]
    expect((await other.admin.send('POST', '/company-members/invite', { company: other.company, email: c.admin.email, role: 'member' })).status).toBe(200)
    expect((await send(c.admin)).company).toBe(c.company)
  })

  it('signed out, with the name and address of a company admin typed, or with a company in the body: as today', async () => {
    const c = await own(firm())
    const typed = { companyName: await nameOf(c.company), email: c.admin.email, company: c.company, company_id: c.company }
    expect(await send(new Browser(), typed)).toEqual(today)
    const res = await form('/quote-requests/submit', { ...quoteBody(typed), teamSize: '5' }, ip())
    expect([res.status, await linked(c.admin.email)]).toEqual([303, null])
  })

  it('a role or a place taken away in the same moment: not linked', async () => {
    for (const change of [`UPDATE company_members SET member_role = 'member' WHERE id = $1`, 'DELETE FROM company_members WHERE id = $1']) {
      const c = await own(firm())
      const other = await payload.db.pool.connect()
      try {
        await other.query('BEGIN')
        await other.query('SELECT 1 FROM companies WHERE id = $1 FOR UPDATE', [c.company]) // as `lockCompany`
        await other.query(change, [c.adminRow])
        const answer = send(c.admin)
        await endedOrWaiting(payload, answer)
        await other.query('COMMIT')
        expect(await answer, change).toEqual(today)
      } finally {
        other.release()
      }
    }
  })

  it('needs no second connection', async () => {
    const c = await own(firm())
    const calls = [0, 1, 2].map(() => () => c.admin.send('POST', '/quote-requests/submit', quoteBody()))
    expect(await atOnce(payload, calls, 1)).toMatchObject({ outcome: 'finishes', answers: { 200: 3 } })
  })
})

describe('C8 a company person', () => {
  const download = async (b: Browser, format = 'json') => b.send('POST', '/accounts/export', { currentPassword: PASSWORD, format })
  type File = { quoteRequests: { total: number; newest: { companyName: string; email: string }[] }; signups: { email: string }[] }
  const file = async (b: Browser) => (await download(b)).body as unknown as File

  it('downloads the quotes and the news sign-ups made with this address, and nobody else\'s', async () => {
    const c = await own(firm())
    await newQuote(payload, { email: c.member.email, companyName: 'Quote of the member' })
    await c.admin.send('POST', '/quote-requests/submit', quoteBody({ companyName: 'Same company, another address' }))
    for (const { email } of [c.admin, c.member]) await api('POST', '/signups/subscribe', signupBody({ email }), { ip: ip() })
    await settle()
    const [admin, member] = [await file(c.admin), await file(c.member)]
    expect(admin.quoteRequests).toMatchObject({ total: 1, newest: [{ email: c.admin.email }] })
    expect(admin.signups).toMatchObject([{ email: c.admin.email }])
    expect(member.quoteRequests).toMatchObject({ total: 1, newest: [{ email: c.member.email, companyName: 'Quote of the member' }] })
    expect(member.signups).toMatchObject([{ email: c.member.email }])
    expect((await download(c.admin, 'pdf')).status).toBe(200)
  })

  it('changes its address with the form students have, and the download then follows the new one', async () => {
    const c = await own(firm())
    const next = newEmail()
    await newQuote(payload, { email: next, companyName: 'Made with the new address' })
    expect((await file(c.admin)).quoteRequests.newest).toMatchObject([{ email: c.admin.email }]) // asking for it proves nothing yet
    expect((await c.admin.send('POST', '/accounts/change-email', { email: next, currentPassword: PASSWORD })).status).toBe(200)
    await settle()
    expect((await file(c.admin)).quoteRequests.newest).toMatchObject([{ email: c.admin.email }])
    const token = tokenIn(mail.findLast((m) => m.to === next))
    expect((await new Browser().send('POST', '/accounts/confirm-email-change', { token, password: PASSWORD })).status).toBe(200)
    await settle()
    expect(mail.at(-1)).toMatchObject({ to: c.admin.email, subject: 'Your email address was changed' })
    const again = new Browser()
    expect((await again.send('POST', '/accounts/login', { email: next, password: PASSWORD })).status).toBe(200)
    expect((await file(again)).quoteRequests).toMatchObject({ total: 1, newest: [{ companyName: 'Made with the new address' }] })
    expect((await again.send('GET', '/accounts/me')).body.user.id).toBe(c.admin.id)
    expect(await q(payload, 'SELECT member_role FROM company_members WHERE account_id = $1', [c.admin.id])).toEqual([{ member_role: 'company_admin' }])
  })
})
