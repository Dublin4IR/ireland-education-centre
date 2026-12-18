import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMail, newAccount, newEmail, PASSWORD, settle, signUpBody, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { accept, linkFor, newCompany, newQuote, q, waitingInvite } from './companies.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { deletePerson } from '../src/accounts/deletePerson'
import { exportPerson } from '../src/accounts/exportPerson'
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
  it('Sales invites, the contact joins with one click and is the first company admin; the quote is linked', async () => {
    const quote = await newQuote(payload, { companyName: 'Joined Ltd' })
    const res = await sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id })
    expect(res.status).toBe(200)
    expect(waiting).toHaveLength(1) // the email waits until after the answer
    await settle()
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
    expect((await q(payload, 'SELECT main_contact_account_id FROM companies WHERE id = $1', [res.body.company]))[0].main_contact_account_id).toBe(admin.id)
    // The usual sign-in: a session row and a successful line in the sign-in log.
    expect(await q(payload, 'SELECT success FROM signin_log WHERE account_id = $1', [admin.id])).toEqual([{ success: true }])
    expect(await q(payload, 'SELECT 1 FROM accounts_sessions WHERE _parent_id = $1', [admin.id])).toHaveLength(1)
  })

  it('two clicks at once make one company; a second invite renews the first and stops its link', async () => {
    const quote = await newQuote(payload)
    const both = await Promise.all([1, 2].map(() => sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id })))
    expect(both.map((r) => r.status)).toEqual([200, 200])
    expect(both[0].body.company).toBe(both[1].body.company)
    expect(both[0].body.member).toBe(both[1].body.member)
    await settle()
    expect(await q(payload, 'SELECT 1 FROM company_members WHERE company_id = $1', [both[0].body.company])).toHaveLength(1)
    const [first, second] = mail.map((m) => tokenOf(m.html))
    expect((await new Browser().send('POST', '/company-members/accept', { token: first, name: 'X' })).status).toBe(400)
    expect((await new Browser().send('POST', '/company-members/accept', { token: second, name: 'X' })).status).toBe(200)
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

  it('a password chosen when accepting works for signing in; without one, "forgot password" sets it', async () => {
    const { company, admin } = await newCompany(payload, mail, sales)
    const withPassword = await waitingInvite(payload, admin, company)
    await accept(mail, withPassword.email, { name: 'P', password: PASSWORD })
    expect((await new Browser().send('POST', '/accounts/login', { email: withPassword.email, password: PASSWORD })).status).toBe(200)

    const without = await waitingInvite(payload, admin, company)
    await accept(mail, without.email)
    expect((await new Browser().send('POST', '/accounts/login', { email: without.email, password: PASSWORD })).status).toBe(401)
    mail.length = 0
    expect((await new Browser().send('POST', '/accounts/forgot-password', { email: without.email })).status).toBe(200)
    await settle()
    const reset = await new Browser().send('POST', '/accounts/reset-password', { token: linkFor(mail, without.email), password: PASSWORD })
    expect(reset.status).toBe(200)
    expect((await new Browser().send('POST', '/accounts/login', { email: without.email, password: PASSWORD })).status).toBe(200)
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
    const res = await new Browser().send('POST', '/company-members/accept', { token, name: 'X' })
    expect(res.status).toBe(409)
    expect(await q(payload, 'SELECT 1 FROM company_members WHERE account_id = $1', [id])).toEqual([])
    expect(await q(payload, 'SELECT invite_token_hash IS NOT NULL AS waiting FROM company_members WHERE invite_email = $1', [email])).toEqual([{ waiting: true }])
  })

  it('a refused account create leaves the invite waiting (one transaction)', async () => {
    const { company, admin } = await newCompany(payload, mail, sales)
    const { email } = await waitingInvite(payload, admin, company)
    const spy = vi.spyOn(payload, 'create').mockRejectedValueOnce(new Error('database said no'))
    try {
      expect((await new Browser().send('POST', '/company-members/accept', { token: linkFor(mail, email), name: 'X' })).status).toBe(500)
    } finally {
      spy.mockRestore()
    }
    expect(await q(payload, 'SELECT invite_token_hash IS NOT NULL AS waiting, account_id FROM company_members WHERE invite_email = $1', [email])).toEqual([{ waiting: true, account_id: null }])
    await accept(mail, email)
  })
})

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

  it("a confirmed student's delete and the privacy tool leave a quote that became a company", async () => {
    const student = await newAccount(payload)
    await newQuote(payload, { email: student.email }) // deleted with the account
    const kept = await newQuote(payload, { email: student.email })
    expect((await sales.send('POST', '/company-members/invite-from-quote', { quote: kept.id, email: newEmail() })).status).toBe(200)
    expect(await deletePerson(payload, student.id)).toBe(true)
    expect(await q(payload, 'SELECT id FROM quote_requests WHERE email = $1', [student.email])).toEqual([{ id: kept.id }])
    await newQuote(payload, { email: student.email }) // deleted by the privacy tool
    expect(await eraseLeadsOf(payload, student.email)).toEqual({ quoteRequests: 1, signups: 0 })
    expect((await q(payload, 'SELECT id FROM quote_requests WHERE email = $1', [student.email])).map((r) => r.id)).toEqual([kept.id])
  })

  it('the leads job keeps old quotes that became a company, answered or not', async () => {
    const months = (await payload.findGlobal({ slug: 'retention-settings' })).leadsMonths
    const old = `now() - make_interval(months => ${months + 1})`
    const make = async (status: string, company: boolean) => {
      const { id } = await newQuote(payload)
      if (company) expect((await sales.send('POST', '/company-members/invite-from-quote', { quote: id, email: newEmail() })).status).toBe(200)
      await q(payload, `UPDATE quote_requests SET status = $2::text::enum_quote_requests_status, created_at = ${old}, acted_on = CASE WHEN $2::text = 'new' THEN NULL ELSE ${old} END WHERE id = $1`, [id, status])
      return id
    }
    const ids = { answered: await make('won', true), unanswered: await make('new', true), gone: await make('won', false), goneToo: await make('new', false) }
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
