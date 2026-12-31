import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMail, newAccount, newEmail, PASSWORD, settle, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newCompany, newQuote, q } from './companies.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { quoteBody } from './leads.helpers'
import { NEW, printed, ROLES } from './staffAccount.helpers'
import { BY_STAFF, exportPerson } from '../src/accounts/exportPerson'
import { createLocalReq } from 'payload'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(async () => {
  mail = fakeMail(payload)
  waiting.length = 0
  await q(payload, 'DELETE FROM form_rate')
})
const account = async (kind: 'student' | 'company') => {
  const { email } = await newAccount(payload, { kind })
  const browser = new Browser()
  expect((await browser.send('POST', '/accounts/login', { email, password: PASSWORD })).status).toBe(200)
  return browser
}

describe('E8', () => {
  it('nobody but an Admin past 2-step sets off an email to a colleague', async () => {
    const them = await newStaff(payload, 'editor')
    const halfway = new Browser()
    await halfway.login((await newStaff(payload, 'admin')).email)
    const others = await Promise.all(ROLES.filter((r) => r !== 'admin').map((r) => staffBrowser(payload, r)))
    for (const by of [new Browser(), halfway, ...others, await account('student'), await account('company')]) {
      for (const data of [{ password: NEW }, { email: newEmail() }]) expect([401, 403, 404]).toContain((await by.send('PATCH', `/users/${them.id}`, data)).status)
      expect([401, 403]).toContain((await by.send('POST', `/users/${them.id}/reset-2fa`)).status)
    }
    await settle()
    expect(mail).toEqual([])
  })

  it('a hostile name is only text in the email, and no address, name or password gets into the log', async () => {
    const boss = await staffBrowser(payload, 'admin')
    const { id, email } = await newStaff(payload, 'editor')
    await q(payload, 'UPDATE users SET name = $2 WHERE id = $1', [id, '<a href="https://evil.test">Click</a>'])
    const next = newEmail()
    const log = await printed(payload, async () => {
      expect((await boss.send('PATCH', `/users/${id}`, { email: next, password: NEW })).status).toBe(200)
      await settle()
    })
    expect(mail).toHaveLength(2)
    for (const { html } of mail) expect(html).not.toMatch(/<a href="https:\/\/evil/)
    for (const secret of [email, next, NEW, 'evil']) expect(log).not.toContain(secret)
  })
})

describe('C7', () => {
  it('every other login leaves a quote without a company: each staff role, a student, a company person in no company', async () => {
    const people = [...(await Promise.all(ROLES.map((r) => staffBrowser(payload, r)))), await account('student'), await account('company')]
    for (const by of people) {
      const body = quoteBody()
      expect(await by.send('POST', '/quote-requests/submit', body)).toMatchObject({ status: 200, body: { message: 'We got your request. Someone will be in touch.' } })
      expect(await q(payload, 'SELECT company_id FROM quote_requests WHERE email = $1', [body.email])).toEqual([{ company_id: null }])
    }
  })

  it('a page of another site cannot send one with the login of a company admin', async () => {
    const c = await newCompany(payload, mail, await staffBrowser(payload, 'sales'))
    const body = quoteBody()
    const res = await c.admin.fetch('POST', '/quote-requests/submit', JSON.stringify(body), { origin: 'https://evil.test' })
    expect((await res.json()).message ?? '').not.toContain('page of')
    expect((await q(payload, 'SELECT company_id FROM quote_requests WHERE email = $1', [body.email])).map((r) => r.company_id)).not.toContain(c.company)
  })
})

describe('C8', () => {
  it('an address that nobody confirmed brings no rows, for a company person as for a student', async () => {
    for (const kind of ['student', 'company'] as const) {
      const { id, email } = await newAccount(payload, { kind, _verified: false })
      await newQuote(payload, { email })
      const req = await createLocalReq({ user: { id, kind, collection: 'accounts' } as never }, payload)
      expect((await exportPerson(req, { id }, BY_STAFF))!.quoteRequests, kind).toEqual({ total: 0, newest: [] })
    }
  })
})
