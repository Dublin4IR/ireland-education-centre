import type { Payload } from 'payload'
import { expect } from 'vitest'
import { newEmail, PASSWORD, settle, tokenIn } from './accounts.helpers'
import { Browser } from './http' // before anything from src, see the trap in its file

// Company accounts (M10). Test files using these also need, in the file itself:
//   vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
//   vi.mock('next/server', ...) with `after` pushing to `waiting` (test/accounts.helpers.ts)

type Mail = { to: string; subject: string; html: string }

export const q = async (payload: Payload, text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows

// A quote request as the public form leaves it.
export const newQuote = async (payload: Payload, more: { companyName?: string; email?: string } = {}) => {
  const email = more.email ?? newEmail()
  const [{ id }] = await q(payload, `INSERT INTO quote_requests (company_name, contact_name, email, topic, team_size) VALUES ($1, 'Sam Test', $2, 'Other', 5) RETURNING id`, [
    more.companyName ?? `Example ${crypto.randomUUID().slice(0, 8)} Ltd`,
    email,
  ])
  return { id: id as string, email }
}

export const linkFor = (mail: Mail[], to: string) => tokenIn(mail.findLast((m) => m.to === to))

// Opens the newest invite to `to` in a new browser and accepts it, which signs a new person in.
export const accept = async (mail: Mail[], to: string, body: object = {}) => {
  const browser = new Browser()
  const res = await browser.send('POST', '/company-members/accept', { token: linkFor(mail, to), name: 'Test Person', password: PASSWORD, ...body })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  const id = (await browser.send('GET', '/accounts/me')).body.user?.id as string | undefined
  return Object.assign(browser, { email: to, id: id ?? '' })
}

export type Person = Awaited<ReturnType<typeof accept>>

// Sales invites a company from a new quote; its first admin and one member join.
export const newCompany = async (payload: Payload, mail: Mail[], sales: Browser, more: { companyName?: string } = {}) => {
  const quote = await newQuote(payload, more)
  const invited = await sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id })
  expect(invited.status, JSON.stringify(invited.body)).toBe(200)
  await settle()
  const company = invited.body.company as string
  const admin = await accept(mail, quote.email)
  const memberEmail = newEmail()
  expect((await admin.send('POST', '/company-members/invite', { company, email: memberEmail, role: 'member' })).status).toBe(200)
  await settle()
  const member = await accept(mail, memberEmail)
  const rowOf = async (account: string) => (await q(payload, 'SELECT id FROM company_members WHERE account_id = $1 AND company_id = $2', [account, company]))[0]?.id as string
  return { company, quote, admin, member, adminRow: await rowOf(admin.id), memberRow: await rowOf(member.id) }
}

// A waiting invite in the company, made by its admin.
export const waitingInvite = async (payload: Payload, admin: Browser, company: string, role = 'member') => {
  const email = newEmail()
  const res = await admin.send('POST', '/company-members/invite', { company, email, role })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  await settle()
  return { email, row: res.body.member as string }
}
