import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, fakeMail, newAccount, newEmail, PASSWORD, settle, signUpBody, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { accept, linkFor, newCompany, newQuote, q, waitingInvite } from './companies.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { deletePerson } from '../src/accounts/deletePerson'
import { exportPerson } from '../src/accounts/exportPerson'
import { hashToken } from '../src/companies/data'
import { lockCompany } from '../src/companies/endpoints'
import { deleteOldLeads, eraseLeadsOf } from '../src/leads/data'
import type { Account } from '../src/payload-types'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let sales: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent' // payload-totp logs an error per request: Next's cookies() needs a running server
  sales = await staffBrowser(payload, 'sales')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => {
  mail.length = waiting.length = 0
})

describe('a company from its quote', () => {
  it('Sales invites, the contact joins with a password and is the first company admin; the quote is linked', async () => {
    const quote = await newQuote(payload, { companyName: 'Joined Ltd' })
    const res = await sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id })
    expect(res.status).toBe(200)
    expect(res.body.message).toBe(`The invite was sent to ${quote.email}. The link works for 7 days.`) // so it was sent before the answer
    expect(mail.map((m) => m.to)).toEqual([quote.email])
    expect(mail[0].html).toContain('/account/company/accept?token=')
    const [company] = await q(payload, 'SELECT name, trusted, blocked, main_contact_account_id FROM companies WHERE id = $1', [res.body.company])
    expect(company).toEqual({ name: 'Joined Ltd', trusted: false, blocked: false, main_contact_account_id: null })
    expect((await q(payload, 'SELECT company_id FROM quote_requests WHERE id = $1', [quote.id]))[0].company_id).toBe(res.body.company)
    const [stored] = await q(payload, 'SELECT invite_token_hash, invite_expires_at FROM company_members WHERE id = $1', [res.body.member])
    expect(stored.invite_token_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(stored.invite_token_hash).not.toBe(linkFor(mail, quote.email)) // only the hash is kept
    const days = (new Date(stored.invite_expires_at).getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(6.99)
    expect(days).toBeLessThan(7.01)

    const admin = await accept(mail, quote.email, { name: 'First Admin' })
    expect(admin.id).not.toBe('')
    const [account] = await q(payload, 'SELECT kind, name, _verified, last_signin_at FROM accounts WHERE id = $1', [admin.id])
    expect(account).toMatchObject({ kind: 'company', name: 'First Admin', _verified: true })
    expect(account.last_signin_at).not.toBeNull()
    expect(await q(payload, 'SELECT member_role, invite_email, invite_token_hash, invite_expires_at FROM company_members WHERE account_id = $1', [admin.id])).toEqual([
      { member_role: 'company_admin', invite_email: null, invite_token_hash: null, invite_expires_at: null },
    ])
    // Nothing writes the old main contact any more: the people list says who the admins are.
    expect((await q(payload, 'SELECT main_contact_account_id FROM companies WHERE id = $1', [res.body.company]))[0].main_contact_account_id).toBeNull()
    // The usual sign-in: a session row and a successful line in the sign-in log.
    expect(await q(payload, 'SELECT success FROM signin_log WHERE account_id = $1', [admin.id])).toEqual([{ success: true }])
    expect(await q(payload, 'SELECT 1 FROM accounts_sessions WHERE _parent_id = $1', [admin.id])).toHaveLength(1)
  })

  it('two clicks at once make one company and one invite, and the newest link works', async () => {
    const quote = await newQuote(payload)
    const both = await Promise.all([1, 2].map(() => sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id })))
    expect(both.map((r) => r.status)).toEqual([200, 200])
    expect(both[0].body.company).toBe(both[1].body.company)
    expect(both[0].body.member).toBe(both[1].body.member)
    await settle()
    const rows = await q(payload, 'SELECT invite_token_hash FROM company_members WHERE company_id = $1', [both[0].body.company])
    expect(rows).toHaveLength(1)
    // An email carries the link as it is when it goes out, so both can have the newest one.
    const newest = mail.map((m) => tokenOf(m.html)).find((token) => hashToken(token) === rows[0].invite_token_hash)
    expect((await new Browser().send('POST', '/company-members/accept', { token: newest, name: 'X', password: PASSWORD })).status).toBe(200)
  })

  it('a second invite and a new link each stop the link before, and "Send a new link" says so', async () => {
    const quote = await newQuote(payload)
    const press = async (path: string, body: object) => {
      const res = await sales.send('POST', `/company-members/${path}`, body)
      expect(res.status).toBe(200)
      await settle()
      return { ...res.body, token: tokenOf(mail.at(-1)!.html) }
    }
    const first = await press('invite-from-quote', { quote: quote.id })
    const second = await press('invite-from-quote', { quote: quote.id })
    const third = await press('resend', { member: first.member })
    expect(second.message).toBe(`The invite was sent to ${quote.email}. The link works for 7 days.`)
    expect(third.message).toBe(`The invite was sent to ${quote.email}. The link works for 7 days. The old link no longer works.`)
    const join = async (token: string) => (await new Browser().send('POST', '/company-members/accept', { token, name: 'X', password: PASSWORD })).status
    expect([await join(first.token), await join(second.token), await join(third.token)]).toEqual([400, 400, 200])
  })

  it('Sales can invite another company admin to the same company, at another address, after the first one left', async () => {
    const { company, quote, admin } = await newCompany(payload, mail, sales)
    expect(await deletePerson(payload, admin.id)).toBe(true) // not refused for the last admin (doc 07 7.1)
    const other = newEmail()
    const res = await sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id, email: other })
    expect(res.body.company).toBe(company)
    await settle()
    const next = await accept(mail, other)
    expect(await q(payload, 'SELECT member_role FROM company_members WHERE account_id = $1', [next.id])).toEqual([{ member_role: 'company_admin' }])
  })

  it('a company admin invites a member, who sees a plain "ready" page; the member list shows both', async () => {
    const { company, admin, member } = await newCompany(payload, mail, sales)
    expect(await q(payload, 'SELECT member_role FROM company_members WHERE account_id = $1', [member.id])).toEqual([{ member_role: 'member' }])
    const pending = await waitingInvite(payload, admin, company, 'company_admin')
    const { membersOf } = await import('../src/companies/data')
    const list = await membersOf(payload.db.drizzle, company, admin.id)
    expect(list.map((p) => [p.email, p.role, p.joined, p.you])).toEqual([
      [admin.email, 'company_admin', true, true],
      [member.email, 'member', true, false],
      [pending.email, 'company_admin', false, false],
    ])
  })

  it('a new person chooses a password when joining: without one, or with a short one, nothing happens and the link still works', async () => {
    const { company, admin } = await newCompany(payload, mail, sales)
    const { email } = await waitingInvite(payload, admin, company)
    for (const password of [undefined, null, '', 'too-short-1']) {
      const res = await new Browser().send('POST', '/company-members/accept', { token: linkFor(mail, email), name: 'P', password })
      expect(res.status, String(password)).toBe(400)
      expect(JSON.stringify(res.body)).toContain('Use at least 12 characters.')
    }
    expect(await q(payload, 'SELECT 1 FROM accounts WHERE email = $1', [email])).toEqual([])
    await accept(mail, email)
    expect((await new Browser().send('POST', '/accounts/login', { email, password: PASSWORD })).status).toBe(200)
  })

  it('someone with a company account already (removed earlier) joins again with it and signs in with their own password', async () => {
    const { company, admin, member, memberRow } = await newCompany(payload, mail, sales)
    expect((await admin.send('POST', '/company-members/remove', { member: memberRow })).status).toBe(200)
    expect(await q(payload, 'SELECT kind FROM accounts WHERE id = $1', [member.id])).toEqual([{ kind: 'company' }]) // the account stays
    expect((await admin.send('POST', '/company-members/invite', { company, email: member.email, role: 'member' })).status).toBe(200)
    await settle()
    const token = linkFor(mail, member.email)
    const fresh = new Browser()
    const withPassword = await fresh.send('POST', '/company-members/accept', { token, password: 'a-new-password-12' })
    expect(withPassword.status).toBe(400) // a password is only for a new account
    const res = await fresh.send('POST', '/company-members/accept', { token })
    expect(res.body).toMatchObject({ signedIn: false })
    expect((await fresh.send('GET', '/accounts/me')).body.user).toBeNull() // no session made
    expect(await q(payload, 'SELECT member_role FROM company_members WHERE account_id = $1', [member.id])).toEqual([{ member_role: 'member' }])
  })

  it('a student account cannot join a company; the invite is not used up', async () => {
    const { company, admin } = await newCompany(payload, mail, sales)
    const { email, id } = await newAccount(payload)
    expect((await admin.send('POST', '/company-members/invite', { company, email, role: 'member' })).status).toBe(200) // says nothing about the address
    await settle()
    const token = linkFor(mail, email)
    const res = await new Browser().send('POST', '/company-members/accept', { token, name: 'X', password: PASSWORD })
    expect(res.status).toBe(409)
    expect(await q(payload, 'SELECT 1 FROM company_members WHERE account_id = $1', [id])).toEqual([])
    expect(await q(payload, 'SELECT invite_token_hash IS NOT NULL AS waiting FROM company_members WHERE invite_email = $1', [email])).toEqual([{ waiting: true }])
  })

  it('an unconfirmed student account at the address does not block: accepting deletes it and makes a company account', async () => {
    const { company, admin } = await newCompany(payload, mail, sales)
    const { email, id } = await newAccount(payload, { _verified: false })
    await q(payload, `INSERT INTO signin_log (account_id, success) VALUES ($1, false)`, [id])
    expect((await admin.send('POST', '/company-members/invite', { company, email, role: 'member' })).status).toBe(200)
    await settle()
    const joined = await accept(mail, email, { name: 'Real Owner', password: 'a-new-password-12' })
    expect(joined.id).not.toBe('')
    expect(await q(payload, 'SELECT kind, _verified FROM accounts WHERE email = $1', [email])).toEqual([{ kind: 'company', _verified: true }])
    expect(await q(payload, 'SELECT 1 FROM accounts WHERE id = $1', [id])).toEqual([])
    expect(await q(payload, 'SELECT 1 FROM signin_log WHERE account_id = $1', [id])).toEqual([]) // owned nothing else
    expect(await q(payload, 'SELECT member_role FROM company_members WHERE account_id = $1', [joined.id])).toEqual([{ member_role: 'member' }])
  })

  it('a student who confirms between the page check and the claim keeps the address; the invite is not used up', async () => {
    const { company, admin } = await newCompany(payload, mail, sales)
    const { email, id } = await newAccount(payload, { _verified: false })
    expect((await admin.send('POST', '/company-members/invite', { company, email, role: 'member' })).status).toBe(200)
    await settle()
    const real = payload.db.findOne.bind(payload.db)
    const spy = vi.spyOn(payload.db, 'findOne').mockImplementationOnce(async (args) => {
      const found = await real(args)
      await q(payload, 'UPDATE accounts SET _verified = true WHERE id = $1', [id])
      return found
    })
    try {
      expect((await new Browser().send('POST', '/company-members/accept', { token: linkFor(mail, email), name: 'X', password: PASSWORD })).status).toBe(409)
    } finally {
      spy.mockRestore()
    }
    expect(await q(payload, 'SELECT kind, _verified FROM accounts WHERE id = $1', [id])).toEqual([{ kind: 'student', _verified: true }])
    expect(await q(payload, 'SELECT invite_token_hash IS NOT NULL AS waiting FROM company_members WHERE invite_email = $1', [email])).toEqual([{ waiting: true }])
  })

  it('a refused account create leaves the invite waiting (one transaction)', async () => {
    const { company, admin } = await newCompany(payload, mail, sales)
    const { email } = await waitingInvite(payload, admin, company)
    const spy = vi.spyOn(payload, 'create').mockRejectedValueOnce(new Error('database said no'))
    try {
      expect((await new Browser().send('POST', '/company-members/accept', { token: linkFor(mail, email), name: 'X', password: PASSWORD })).status).toBe(500)
    } finally {
      spy.mockRestore()
    }
    expect(await q(payload, 'SELECT invite_token_hash IS NOT NULL AS waiting, account_id FROM company_members WHERE invite_email = $1', [email])).toEqual([{ waiting: true, account_id: null }])
    await accept(mail, email)
  })
})

describe("a company person's own account (GDPR)", () => {
  it('downloads their data, JSON and PDF, from the company pages; the Companies part comes with the messages (step 4)', async () => {
    const { admin } = await newCompany(payload, mail, sales, { companyName: 'Download Ltd' })
    const page = { 'x-iec-student': admin.id }
    const res = await admin.fetch('POST', '/accounts/export', JSON.stringify({ format: 'json', currentPassword: 'x' }), page)
    expect(res.status).toBe(400) // joined without a password: none works until "forgot password"
    const withPassword = await newCompanyPerson({ companyName: 'Password Ltd' })
    const json = await (await withPassword.browser.fetch('POST', '/accounts/export', JSON.stringify({ format: 'json', currentPassword: PASSWORD }), { 'x-iec-student': withPassword.id })).json()
    expect(Object.keys(json).indexOf('companies')).toBe(Object.keys(json).indexOf('messages') + 1)
    expect(json.companies).toEqual([{ company: 'Password Ltd', role: 'company_admin', since: expect.any(String) }])
    const pdf = await withPassword.browser.fetch('POST', '/accounts/export', JSON.stringify({ format: 'pdf', currentPassword: PASSWORD }), { 'x-iec-student': withPassword.id })
    expect([pdf.status, pdf.headers.get('content-type')]).toEqual([200, 'application/pdf'])
  })

  it('the last company admin may delete their account: the company and its quote stay, the email says so', async () => {
    const { browser, id, email, company, quote } = await newCompanyPerson()
    expect((await browser.send('POST', '/accounts/change-password', { currentPassword: PASSWORD, newPassword: 'a-changed-password-56' })).status).toBe(200)
    expect((await browser.send('POST', '/accounts/delete', { currentPassword: 'a-changed-password-56' })).status).toBe(200)
    await settle()
    expect(await q(payload, 'SELECT 1 FROM accounts WHERE id = $1', [id])).toEqual([])
    expect(await q(payload, 'SELECT 1 FROM company_members WHERE company_id = $1 AND account_id IS NOT NULL', [company])).toEqual([])
    expect(await q(payload, 'SELECT company_id FROM quote_requests WHERE id = $1', [quote])).toEqual([{ company_id: company }])
    const sent = mail.findLast((m) => m.to === email)!
    expect(sent.subject).toBe('Your account was deleted')
    expect(sent.html).toContain('your place in each company')
    expect(sent.html).not.toContain('saved courses')
    // Sales invites a new company admin from the same quote, while it is kept.
    expect((await sales.send('POST', '/company-members/invite-from-quote', { quote, email: newEmail() })).status).toBe(200)
  })

  it('once nobody is in the company, an old quote of it goes with the leads job like any other', async () => {
    const { browser, company, quote } = await newCompanyPerson()
    const months = (await payload.findGlobal({ slug: 'retention-settings' })).leadsMonths
    await q(payload, `UPDATE quote_requests SET created_at = now() - make_interval(months => ${months + 1}) WHERE id = $1`, [quote])
    await deleteOldLeads(payload)
    expect(await q(payload, 'SELECT 1 FROM quote_requests WHERE id = $1', [quote])).toHaveLength(1) // someone is in it
    expect((await browser.send('POST', '/accounts/delete', { currentPassword: PASSWORD })).status).toBe(200)
    await deleteOldLeads(payload)
    expect(await q(payload, 'SELECT 1 FROM quote_requests WHERE id = $1', [quote])).toEqual([])
    expect(await q(payload, 'SELECT 1 FROM companies WHERE id = $1', [company])).toHaveLength(1) // the company row stays, without people
  })
})

it('the company lock refuses the plain connection and works in a real transaction', async () => {
  const { company } = await newCompany(payload, mail, sales)
  await expect(lockCompany(payload.db.drizzle as never, company)).rejects.toThrow('inside a transaction')
  await payload.db.drizzle.transaction((tx) => lockCompany(tx, company))
})

describe('expired invites', () => {
  // Through the job's own route, as Vercel starts it. Its status is the leads part's (whose cap other files' old quotes
  // may reach); the invites go first either way.
  const run = () => {
    vi.stubEnv('CRON_SECRET', 'fake-cron-secret-1234')
    return api('POST', '/jobs/delete-old-leads', undefined, { headers: { authorization: 'Bearer fake-cron-secret-1234' } })
  }
  it('the daily leads job deletes invites whose link ended more than 7 days ago, and nothing else', async () => {
    const { company, admin, adminRow, memberRow } = await newCompany(payload, mail, sales)
    const old = await waitingInvite(payload, admin, company)
    const recent = await waitingInvite(payload, admin, company)
    const fresh = await waitingInvite(payload, admin, company)
    await q(payload, `UPDATE company_members SET invite_expires_at = now() - interval '8 days' WHERE id = $1`, [old.row])
    await q(payload, `UPDATE company_members SET invite_expires_at = now() - interval '6 days' WHERE id = $1`, [recent.row])
    await q(payload, `UPDATE company_members SET created_at = now() - interval '5 years' WHERE id = ANY($1)`, [[adminRow, memberRow]]) // joined rows never go
    await run()
    const left = (await q(payload, 'SELECT id FROM company_members WHERE company_id = $1', [company])).map((r) => r.id).sort()
    expect(left).toEqual([adminRow, memberRow, recent.row, fresh.row].sort())
  })
})

// A company admin who chose a password when accepting.
const newCompanyPerson = async (more: { companyName?: string } = {}) => {
  const quote = await newQuote(payload, more)
  expect((await sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id })).status).toBe(200)
  await settle()
  const browser = await accept(mail, quote.email, { name: 'Pat Test', password: PASSWORD })
  const [{ company_id: company }] = await q(payload, 'SELECT company_id FROM quote_requests WHERE id = $1', [quote.id])
  return { browser, id: browser.id, email: quote.email, company: company as string, quote: quote.id }
}

const tokenOf = (html: string) => html.match(/token=([0-9a-f]+)/)![1]

describe('deleting and exporting a person', () => {
  it('the delete routine removes the person from their companies; the company and its quote stay', async () => {
    const { company, quote, admin, member } = await newCompany(payload, mail, sales)
    expect(await deletePerson(payload, member.id)).toBe(true)
    expect(await q(payload, 'SELECT account_id FROM company_members WHERE company_id = $1', [company])).toEqual([{ account_id: admin.id }])
    expect(await deletePerson(payload, admin.id)).toBe(true)
    expect(await q(payload, 'SELECT 1 FROM company_members WHERE company_id = $1', [company])).toEqual([])
    expect(await q(payload, 'SELECT main_contact_account_id FROM companies WHERE id = $1', [company])).toEqual([{ main_contact_account_id: null }])
    expect(await q(payload, 'SELECT company_id FROM quote_requests WHERE id = $1', [quote.id])).toEqual([{ company_id: company }])
  })

  it("a confirmed student's delete and the privacy tool leave a quote that became a company someone joined, and only that", async () => {
    const student = await newAccount(payload)
    await newQuote(payload, { email: student.email }) // deleted with the account
    const invitedOnly = await newQuote(payload, { email: student.email }) // invited, nobody joined: deleted too
    expect((await sales.send('POST', '/company-members/invite-from-quote', { quote: invitedOnly.id, email: newEmail() })).status).toBe(200)
    const kept = await newQuote(payload, { email: student.email })
    const joiner = newEmail()
    expect((await sales.send('POST', '/company-members/invite-from-quote', { quote: kept.id, email: joiner })).status).toBe(200)
    await settle()
    await accept(mail, joiner)
    expect(await deletePerson(payload, student.id)).toBe(true)
    expect(await q(payload, 'SELECT id FROM quote_requests WHERE email = $1', [student.email])).toEqual([{ id: kept.id }])
    await newQuote(payload, { email: student.email }) // deleted by the privacy tool
    expect(await eraseLeadsOf(payload, student.email)).toEqual({ quoteRequests: 1, signups: 0 })
    expect((await q(payload, 'SELECT id FROM quote_requests WHERE email = $1', [student.email])).map((r) => r.id)).toEqual([kept.id])
  })

  it('the leads job keeps old quotes that became a company someone joined, answered or not; an invite nobody accepted keeps nothing', async () => {
    const months = (await payload.findGlobal({ slug: 'retention-settings' })).leadsMonths
    const old = `now() - make_interval(months => ${months + 1})`
    const make = async (status: string, company: 'joined' | 'invited' | false) => {
      const { id } = await newQuote(payload)
      const to = newEmail()
      if (company) expect((await sales.send('POST', '/company-members/invite-from-quote', { quote: id, email: to })).status).toBe(200)
      await settle()
      if (company === 'joined') await accept(mail, to)
      await q(payload, `UPDATE quote_requests SET status = $2::text::enum_quote_requests_status, created_at = ${old}, acted_on = CASE WHEN $2::text = 'new' THEN NULL ELSE ${old} END WHERE id = $1`, [id, status])
      return id
    }
    const ids = {
      answered: await make('won', 'joined'),
      unanswered: await make('new', 'joined'),
      gone: await make('won', false),
      goneToo: await make('new', false),
      invitedOnly: await make('won', 'invited'),
    }
    await deleteOldLeads(payload)
    const left = (await q(payload, 'SELECT id FROM quote_requests WHERE id = ANY($1)', [Object.values(ids)])).map((r) => r.id)
    expect(left.sort()).toEqual([ids.answered, ids.unanswered].sort())
  })

  it("the export lists a company person's companies, and a student's file has none", async () => {
    const { admin } = await newCompany(payload, mail, sales, { companyName: 'Exported Ltd' })
    // As the endpoint runs it: with the person's own rights.
    const exported = async (id: string) => {
      const user = { ...(await payload.findByID({ collection: 'accounts', id })), collection: 'accounts' }
      const [{ hash }] = await q(payload, 'SELECT hash FROM accounts WHERE id = $1', [id])
      return (await exportPerson(await createLocalReq({ user } as never, payload), user as Account, hash))!
    }
    expect((await exported(admin.id)).companies).toEqual([{ company: 'Exported Ltd', role: 'company_admin', since: expect.any(String) }])
    expect((await exported((await newAccount(payload)).id)).companies).toEqual([])
  })
})

it('sign-up stays a student sign-up: no company account can be made without an invite', async () => {
  const email = newEmail()
  expect((await new Browser().send('POST', '/accounts/sign-up', { ...signUpBody(email), kind: 'company' })).status).toBe(200)
  await settle()
  expect(await q(payload, 'SELECT kind FROM accounts WHERE email = $1', [email])).toEqual([{ kind: 'student' }])
})
