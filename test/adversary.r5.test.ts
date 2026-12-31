import type { Payload } from 'payload'
import { createElement } from 'react'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { htmlOf, openWindow } from './accountPages.helpers'
import { api, fakeMail, newAccount, newEmail, settle, waiting } from './accounts.helpers'
import { staffBrowser, whileHeld } from './applications.helpers'
import { newCompany, newQuote, q } from './companies.helpers'
import { emailService, realEmail } from './emailService.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { ip, quoteBody, signupBody } from './leads.helpers'
import { enter } from './typedText.helpers'
import { quotesOf } from '../src/companies/data'
import { mail as send } from '../src/email/mail'
import { usedToday } from '../src/email/resend'
import { deleteEmptyCompanies } from '../src/jobs/retention'

// The attacks on fix round 5. What held stays here as a guard. `it.fails`: a finding, written as it should be.
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }))
vi.mock('@payloadcms/ui', () => ({ useFormFields: () => false })) // Node cannot load the style sheets of this package

let payload: Payload
let s: Awaited<ReturnType<typeof emailService>>
let mail: ReturnType<typeof fakeMail>
let sales: Browser
let admin: Browser
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  vi.stubEnv('CRON_SECRET', 'a-long-enough-secret')
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  s = await emailService(payload)
  ;[sales, admin] = [await staffBrowser(payload, 'sales'), await staffBrowser(payload, 'admin')]
})
afterAll(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  s.stop()
  await payload.destroy()
})
beforeEach(async () => {
  vi.restoreAllMocks()
  waiting.length = 0
  await s.reset()
  s.off()
  mail = fakeMail(payload) // for the companies; `s.on()` brings the service that can refuse
})

const firm = () => `Firm ${crypto.randomUUID()}`
const company = (name = firm()) => newCompany(payload, mail, sales, { companyName: name })
const act = (who: Browser, path: string, body: object) => who.send('POST', `/company-members/${path}`, body)
const adminsOf = async (id: string) => (await q(payload, `SELECT count(*)::int AS n FROM company_members WHERE company_id = $1 AND member_role = 'company_admin' AND account_id IS NOT NULL`, [id]))[0].n as number
const HOUR = 3_600_000

describe('companies, two things at the same moment', () => {
  it('a second membership that starts while a signed-in quote waits for the company: the quote stays with the company named in the answer', async () => {
    const name = firm()
    const [c, other] = [await company(name), await company()]
    const body = quoteBody()
    const res = await whileHeld(payload, ['SELECT 1 FROM companies WHERE id = $1 FOR UPDATE', c.company], () => c.admin.send('POST', '/quote-requests/submit', body), [
      [`INSERT INTO company_members (company_id, account_id, member_role) SELECT '${other.company}', $1, 'company_admin'`, c.admin.id],
    ])
    expect(res.body.message).toContain(name)
    expect((await q(payload, 'SELECT company_id FROM quote_requests WHERE email = $1', [body.email]))[0].company_id).toBe(c.company)
    expect(await quotesOf(payload.db.drizzle, other.company)).toHaveLength(1)
  })

  it('one admin in two windows, and the other admin, all leave or step down at once: one admin is left', async () => {
    for (let n = 0; n < 5; n++) {
      const c = await company()
      expect((await act(c.admin, 'set-role', { member: c.memberRow, role: 'company_admin' })).status).toBe(200)
      const all = await Promise.all([
        act(c.admin, 'remove', { member: c.adminRow }),
        act(c.admin, 'set-role', { member: c.adminRow, role: 'member' }),
        act(c.member, 'set-role', { member: c.memberRow, role: 'member' }),
        act(c.member, 'remove', { member: c.memberRow }),
      ])
      expect(all.map((r) => r.status).filter((status) => ![200, 403, 404, 409].includes(status))).toEqual([])
      expect(await adminsOf(c.company)).toBe(1)
    }
  })

  it('an Admin takes out the last company admin while that person gives the role on, invites and sends a quote: no lock-up, and nothing done after they are out', async () => {
    for (let n = 0; n < 5; n++) {
      const c = await company()
      const [email, body] = [newEmail(), quoteBody()]
      const all = await Promise.all([
        act(admin, 'remove', { member: c.adminRow }),
        act(c.admin, 'set-role', { member: c.memberRow, role: 'company_admin' }),
        act(c.admin, 'invite', { company: c.company, email, role: 'company_admin' }),
        c.admin.send('POST', '/quote-requests/submit', body),
      ])
      expect(all[0].status).toBe(200)
      expect(all.map((r) => r.status).filter((status) => ![200, 404].includes(status))).toEqual([])
      expect(await adminsOf(c.company)).toBe(all[1].status === 200 ? 1 : 0)
      expect(await q(payload, 'SELECT 1 FROM company_members WHERE invite_email = $1', [email])).toHaveLength(all[2].status === 200 ? 1 : 0)
      const [quote] = await q(payload, 'SELECT company_id FROM quote_requests WHERE email = $1', [body.email])
      expect(Boolean(quote.company_id)).toBe(all[3].body.message.includes('on the page of'))
      expect((await act(c.admin, 'invite', { company: c.company, email: newEmail(), role: 'member' })).status).toBe(404)
    }
  })

  it('a quote is taken out, and somebody is invited, while the night job deletes the company: no lock-up, no dead link', async () => {
    for (let n = 0; n < 5; n++) {
      const c = await company()
      await q(payload, 'DELETE FROM company_members WHERE company_id = $1', [c.company])
      await q(payload, `UPDATE companies SET empty_since = now() - interval '10 years' WHERE id = $1`, [c.company])
      const email = newEmail()
      const [, out, invited] = await Promise.all([
        deleteEmptyCompanies(payload),
        act(sales, 'link-quote', { quote: c.quote.id, company: null }),
        act(sales, 'invite', { company: c.company, email, role: 'company_admin' }),
      ])
      expect(out.status).toBe(200)
      expect([200, 404]).toContain(invited.status)
      expect(await q(payload, 'SELECT 1 FROM companies WHERE id = $1', [c.company])).toHaveLength(invited.status === 200 ? 1 : 0)
      expect((await q(payload, 'SELECT company_id FROM quote_requests WHERE id = $1', [c.quote.id]))[0].company_id).toBeNull()
    }
  })

  it('hostile bodies link, invite and take out nothing', async () => {
    const c = await company()
    const free = await newQuote(payload)
    const before = () => q(payload, 'SELECT id, company_id FROM quote_requests ORDER BY id')
    const rows = await before()
    for (const bad of [undefined, '', 0, false, [], {}, [c.company], { equals: c.company }, `${c.company}' OR true`, 'null', '%'])
      expect((await act(sales, 'link-quote', { quote: free.id, company: bad })).status, JSON.stringify(bad)).toBe(400)
    for (const bad of [null, [free.id], { id: free.id }, '%']) {
      expect((await act(sales, 'link-quote', { quote: bad, company: c.company })).status).toBe(400)
      expect((await act(admin, 'remove', { member: bad })).status).toBe(400)
    }
    for (const who of [c.admin, c.member, new Browser()]) {
      expect([401, 403]).toContain((await act(who, 'link-quote', { quote: free.id, company: c.company })).status)
      expect([401, 403]).toContain((await act(who, 'invite-from-quote', { quote: free.id, newCompany: true })).status)
    }
    // Only a true `true` goes on over the hint.
    const same = await newQuote(payload, { companyName: (await q(payload, 'SELECT name FROM companies WHERE id = $1', [c.company]))[0].name.toUpperCase() })
    for (const almost of ['true', 1, [true], {}]) expect((await act(sales, 'invite-from-quote', { quote: same.id, newCompany: almost })).status).toBe(409)
    expect((await before()).filter((r) => r.id !== same.id)).toEqual(rows)
  })
})

describe('the public forms say the same to everybody', () => {
  it('nobody, a student, an unconfirmed one, a company person, staff and switched-off staff: same answer, also over the limit of a mailbox', async () => {
    const c = await company()
    const [student, open, staff, off] = [newEmail(), newEmail(), await newStaff(payload, 'editor'), await newStaff(payload, 'editor')]
    await newAccount(payload, { email: student })
    await newAccount(payload, { email: open, _verified: false })
    await q(payload, `BEGIN; SET LOCAL iec.staff_change = 'on'; UPDATE users SET deactivated_at = now() WHERE id = '${off.id}'; COMMIT`)
    const all = [newEmail(), student, open, c.admin.email, staff.email, off.email]
    for (const path of ['/accounts/forgot-password', '/accounts/resend-confirmation', '/users/forgot-password']) {
      const answers = new Set<string>()
      for (const email of all) {
        for (let n = 0; n < 7; n++) {
          const res = await api('POST', path, { email }, { ip: ip() })
          answers.add(JSON.stringify([res.status, res.text, [...res.headers].filter(([k]) => k !== 'date').sort()]))
          await settle()
        }
      }
      expect([...answers], path).toHaveLength(1)
    }
  })

  it('a company admin learns nothing about an address they invite: a student, a company person elsewhere, staff, nobody', async () => {
    const [c, other, student, staff] = [await company(), await company(), newEmail(), await newStaff(payload, 'editor')]
    await newAccount(payload, { email: student })
    const seen = new Set<string>()
    for (const email of [newEmail(), student, other.admin.email, staff.email]) {
      const res = await act(c.admin, 'invite', { company: c.company, email, role: 'member' })
      const html = await htmlOf(c.admin, `/account/company/members?company=${c.company}`)
      const row = html.split('<tr>').find((r) => r.includes(email))!.split('</tr>')[0]
      seen.add(JSON.stringify([res.status, res.body.message, row]).replaceAll(email, 'X').replace(/<time.*?<\/time>/g, 'T').replace(/[0-9a-f-]{36}/g, 'ID').replace(/_R_\w+/g, 'ID'))
    }
    expect([...seen]).toHaveLength(1)
  })
})

describe('a colleague is told', () => {
  it('whatever the save asks to get back', async () => {
    s.on()
    for (const query of ['select[role]=true', 'depth=0&select[name]=false', 'select[email]=false']) {
      const colleague = await newStaff(payload, 'editor')
      const [old, next] = [realEmail(), realEmail()]
      await payload.update({ collection: 'users', id: colleague.id, data: { email: old } })
      s.got.length = 0
      expect((await admin.send('PATCH', `/users/${colleague.id}?${query}`, { email: next })).status).toBe(200)
      await settle()
      expect(s.got.map((g) => g.to[0]).sort(), query).toEqual([old, next].sort())
    }
  })

  it('a reset link that lies in the old mailbox stops working with the new address', async () => {
    s.on()
    const colleague = await newStaff(payload, 'editor')
    const old = realEmail()
    await payload.update({ collection: 'users', id: colleague.id, data: { email: old } })
    await api('POST', '/users/forgot-password', { email: old }, { ip: ip() })
    await settle()
    const token = /reset\/([0-9a-f]+)/.exec(s.got[0].html)![1]
    expect((await admin.send('PATCH', `/users/${colleague.id}`, { email: realEmail() })).status).toBe(200)
    expect((await new Browser().send('POST', '/users/reset-password', { token, password: 'a-password-of-the-thief-1' })).status).not.toBe(200)
  })
})

describe('the count of the day', () => {
  it('no form writes it, whatever is typed as the address; only the service does', async () => {
    s.on()
    for (const email of ['emails today', 'emails today@mail.example.ie', '"emails today"@mail.example.ie', realEmail()]) {
      for (const path of ['/accounts/forgot-password', '/accounts/resend-confirmation', '/users/forgot-password']) await api('POST', path, { email }, { ip: ip() })
      await api('POST', '/signups/subscribe', signupBody({ email }), { ip: ip() })
      await settle()
    }
    expect(await usedToday(payload)).toBe(0)
    s.used = 80
    await payload.sendEmail({ to: realEmail(), subject: 'x', html: 'x' })
    expect(await usedToday(payload)).toBe(80)
  })

  it('three runs of the queue and a night job at once: each waiting email is tried once, and none is lost', async () => {
    s.on()
    s.mode = 'down'
    const people = await Promise.all(Array.from({ length: 8 }, async () => newAccount(payload, { email: realEmail() })))
    for (const { id } of people) expect(await send(payload, 'alreadyRegistered', { id: String(id) })).toBe('waiting')
    Object.assign(s, { mode: 'ok', got: [] })
    await s.q(`UPDATE payload_jobs SET wait_until = now() - interval '1 minute'`)
    const authorization = 'Bearer a-long-enough-secret'
    await Promise.all([payload.jobs.run(), payload.jobs.run(), payload.jobs.run(), new Browser().fetch('POST', '/jobs/clear-old-logs', undefined, { authorization })])
    expect(s.got.map((g) => g.to[0]).sort()).toEqual(people.map((p) => p.email).sort())
    expect(await s.waits()).toEqual([])
  })
})

// `it.fails` is green for any error, also for one in the steps. So the steps answer with what happened and what should have:
// steps that break end without an error, and the test is red.
const finding = (name: string, steps: () => Promise<[got: unknown, should: unknown]>) =>
  it.fails(name, async () => {
    const seen = await steps().catch((error) => void console.error('the steps of this finding do not work any more', error))
    if (!seen) return
    expect(seen[0]).toEqual(seen[1])
  })
const must = (true_: unknown, what: string) => {
  if (!true_) throw new Error(what)
}

describe('FINDINGS, red until they are repaired', () => {
  finding('F1 refused for the day just before midnight UTC, the answer read just after it: tried again at 00:05, not a day later', async () => {
    s.on()
    s.mode = 'quota'
    const midnight = Date.UTC(2031, 4, 6)
    const [one, two] = [await newAccount(payload, { email: realEmail() }), await newAccount(payload, { email: realEmail() })]
    await q(payload, `UPDATE accounts SET reset_password_token = 'x', reset_password_expiration = $2 WHERE id = $1`, [two.id, new Date(midnight + HOUR / 2).toISOString()])
    // The clock passes midnight while the service answers.
    const real = payload.sendEmail
    const clock = vi.spyOn(Date, 'now')
    payload.sendEmail = (async (m: never) => { clock.mockReturnValue(midnight - 500); try { return await real(m) } finally { clock.mockReturnValue(midnight + 500) } }) as never
    clock.mockReturnValue(midnight - 600)
    must((await send(payload, 'alreadyRegistered', { id: String(one.id) })) === 'waiting', 'it did not wait')
    const [w] = await s.waits()
    clock.mockReturnValue(midnight - 600)
    const password = await send(payload, 'resetPassword', { id: String(two.id) })
    clock.mockRestore()
    must(s.got.length === 2, 'the service was not asked twice')
    return [[new Date(w.wait_until).toISOString(), password], ['2031-05-06T00:05:00.000Z', 'waiting']]
  })

  finding('F2 when the service works again, a password link goes before notices that can wait, so it is not over when its turn comes', async () => {
    s.on()
    s.mode = 'down'
    for (let n = 0; n < 12; n++) await api('POST', '/signups/subscribe', signupBody({ email: realEmail() }), { ip: ip() })
    await settle()
    const { id, email } = await newAccount(payload, { email: realEmail() })
    await api('POST', '/accounts/forgot-password', { email }, { ip: ip() })
    await settle()
    must((await s.waits()).length === 13, 'not all wait')
    await q(payload, `UPDATE accounts SET reset_password_expiration = now() + interval '4 minutes' WHERE id = $1`, [id])
    // Two runs of the queue, five minutes apart.
    const first = (await s.later()).map(([to]) => to)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000)
    const second = (await s.later()).map(([to]) => to)
    vi.restoreAllMocks()
    must(first.length === 10 && second.length >= 2 && !(await s.waits()).length, `${first.length} and ${second.length} went out`)
    return [[...first, ...second].includes(email), true]
  })

  finding('F3 "You left the company." is said only to somebody who left one', async () => {
    const c = await company()
    const html = await htmlOf(c.member, `/account/company?left=${crypto.randomUUID()}`)
    must(html.includes('Your account is ready.'), 'not the page of a member')
    return [html.includes('You left the company.'), false]
  })

  finding('F4 Sales types another address, whose company we have: the page names that company before a second one is made', async () => {
    const [byName, byAddress] = [await company(), await company()]
    const from = (await q(payload, 'SELECT name FROM companies WHERE id = $1', [byName.company]))[0].name as string
    const theirs = (await q(payload, 'SELECT name FROM companies WHERE id = $1', [byAddress.company]))[0].name as string
    const quote = await newQuote(payload, { companyName: from })
    const w = await openWindow()
    const asked: string[] = []
    Object.assign(w.window, { confirm: (words: string) => (asked.push(words), true) })
    const { QuoteDesk } = await import('../src/components/InviteCompany')
    // Its own header beside the one of `Browser` would be two, which no real browser sends.
    const bySales = { fetch: (method: string, path: string, body?: string) => sales.fetch(method, path, body) } as Browser
    await w.showPart(bySales, createElement(QuoteDesk, { quote: quote.id, from, email: quote.email, old: false, company: null, like: [{ id: byName.company, name: from, why: 'the same name' }] }))
    enter(w.window, w.$<HTMLInputElement>('#invite-company-email'), byAddress.admin.email)
    await new Promise((r) => setTimeout(r, 20))
    w.press('Invite as a new company')
    await vi.waitFor(() => expect(w.text()).toMatch(/was sent|have this company already: "/), 10_000).catch(() => must(false, w.text()))
    const told = [...asked, w.text()].join(' ')
    await w.close()
    vi.unstubAllGlobals()
    must(asked.length === 1 && asked[0].includes(byAddress.admin.email), `asked: ${asked.join()}`)
    return [told.includes(theirs), true]
  })

  finding('F5 an Admin switches a colleague off, changes the address and the password, and lets "them" back in: the old address hears of it', async () => {
    s.on()
    const colleague = await newStaff(payload, 'editor')
    const [old, thief] = [realEmail(), realEmail()]
    await payload.update({ collection: 'users', id: colleague.id, data: { email: old } })
    const save = async (data: object) => {
      const res = await admin.send('PATCH', `/users/${colleague.id}`, data)
      must(res.status === 200, JSON.stringify(res.body))
      await settle()
    }
    await save({ deactivatedAt: new Date().toISOString() })
    await save({ email: thief })
    await save({ deactivatedAt: null, password: 'a-password-of-the-thief-1' })
    must((await new Browser().login(thief, 'a-password-of-the-thief-1')).status === 200, 'the thief is not in')
    const told = s.got.map((g) => g.to[0])
    must(told.includes(thief), 'no email at all')
    return [told.includes(old), true]
  })

  finding('F6 a company name cannot turn the words of the hint for Sales around', async () => {
    const name = `${firm()} \u202E`
    await company(name)
    const res = await act(sales, 'invite-from-quote', { quote: (await newQuote(payload, { companyName: name })).id })
    must(res.status === 409, 'no hint')
    return [/\p{Cf}/u.test(res.body.errors[0].message), false]
  })

  finding('F7 a run of the queue is killed, and "send a new link" is refused too before that one is free again: one email goes out, not two', async () => {
    s.on()
    s.mode = 'down'
    const email = realEmail()
    const { body } = await act(sales, 'invite-from-quote', { quote: (await newQuote(payload, { companyName: firm(), email })).id })
    await q(payload, `UPDATE payload_jobs SET processing = true, updated_at = now() - interval '11 minutes'`) // as a killed run leaves it
    must((await act(sales, 'resend', { member: body.member })).body.message.includes('did not take the invite yet'), 'the second one did not wait')
    await new Browser().fetch('POST', '/jobs/scan-check', undefined, { authorization: 'Bearer a-long-enough-secret' }) // every two minutes
    const got = await s.later()
    must(got.length && got.every(([to]) => to === email), JSON.stringify(got))
    return [got.length, 1]
  })
})
