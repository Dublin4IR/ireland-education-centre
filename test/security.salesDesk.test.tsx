import { createLocalReq, type Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMail, newEmail, PASSWORD, settle, waiting } from './accounts.helpers'
import { staffBrowser, whileHeld } from './applications.helpers'
import { accept, linkFor, newCompany, newQuote, q, waitingInvite } from './companies.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { deleteOldLeads } from '../src/leads/data'
import { membershipsOf, quotesOf } from '../src/companies/data'
import { deleteEmptyCompanies } from '../src/jobs/retention'

// The Sales desk: linking a quote to a company, inviting for any company, taking people out, and the two boxes in /admin.
// What it guards: nobody ever sees or gets a quote or a company that is not theirs.

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
// Node cannot load the style sheets of this package.
vi.mock('@payloadcms/ui', () => ({ useFormFields: () => false }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let sales: Browser
let sales2: Browser
let admin: Browser
let CompanyPeople: typeof import('../src/components/CompanyPeople').CompanyPeople
let QuoteCompany: typeof CompanyPeople
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  ;[sales, sales2, admin] = [await staffBrowser(payload, 'sales'), await staffBrowser(payload, 'sales'), await staffBrowser(payload, 'admin')]
  ;({ CompanyPeople, QuoteCompany } = await import('../src/components/CompanyPeople'))
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(async () => {
  mail.length = waiting.length = 0
  await q(payload, 'DELETE FROM form_rate')
})

const link = (who: Browser, quote: string, company: string | null) => who.send('POST', '/company-members/link-quote', { quote, company })
const fromQuote = (who: Browser, body: object) => who.send('POST', '/company-members/invite-from-quote', body)
const companyOf = async (quote: string) => (await q(payload, 'SELECT company_id FROM quote_requests WHERE id = $1', [quote]))[0].company_id as string | null
const said = (res: { body: { errors: { message: string }[] } }) => res.body.errors[0].message
const why = (res: { body: { errors: { data: { errors: { path: string; message: string }[] } }[] } }) => res.body.errors[0].data.errors
const drawnFor = async (what: typeof CompanyPeople, id: string, role: string | null, more: object = { _strategy: 'totp' }) => {
  const user = role && { id: crypto.randomUUID(), role, collection: 'users', ...more }
  const req = await createLocalReq({ user: user as never }, payload)
  return renderToStaticMarkup(await what({ data: { id }, payload, req }))
}
const months = async () => (await payload.findGlobal({ slug: 'retention-settings' })).leadsMonths
const makeOld = async (quote: string) => q(payload, 'UPDATE quote_requests SET created_at = now() - make_interval(months => $2::int, days => 1) WHERE id = $1', [quote, await months()])

describe('linking a quote', () => {
  it("shows it to the admins of that company and nobody else: topic, status and note, never the message; taken out, it is gone", async () => {
    const [a, b] = [await newCompany(payload, mail, sales), await newCompany(payload, mail, sales)]
    const quote = await newQuote(payload)
    await q(payload, `UPDATE quote_requests SET message = 'SECRET-MESSAGE' WHERE id = $1`, [quote.id])
    const seen = async (company: string) => (await quotesOf(payload.db.drizzle, company)).map((r) => r.id)
    expect((await link(sales, quote.id, a.company)).status).toBe(200)
    expect(await seen(a.company)).toContain(quote.id)
    expect(JSON.stringify(await quotesOf(payload.db.drizzle, a.company))).not.toMatch(/SECRET-MESSAGE|Sam Test|@/)
    expect(await seen(b.company)).toEqual([b.quote.id])
    // The sender of the quote became nobody: no member, no invite, no email.
    expect(await q(payload, 'SELECT 1 FROM company_members WHERE company_id = $1', [a.company])).toHaveLength(2)
    await settle()
    expect(mail.filter((m) => m.to === quote.email)).toEqual([])
    expect((await link(sales, quote.id, null)).status).toBe(200)
    expect(await seen(a.company)).toEqual([a.quote.id])
  })

  it('in another company already: 409 with its name, and it stays there; the same link again changes nothing', async () => {
    const [a, b] = [await newCompany(payload, mail, sales, { companyName: `First ${crypto.randomUUID()}` }), await newCompany(payload, mail, sales)]
    const res = await link(sales, a.quote.id, b.company)
    expect([res.status, said(res)]).toEqual([409, `Take it out of "${(await q(payload, 'SELECT name FROM companies WHERE id = $1', [a.company]))[0].name}" first.`])
    expect(await companyOf(a.quote.id)).toBe(a.company)
    expect((await link(sales, a.quote.id, a.company)).status).toBe(200)
  })

  it('an unknown quote or company is a 404, a wrong id a 400, and a missing company never means "take it out"', async () => {
    const a = await newCompany(payload, mail, sales)
    const none = crypto.randomUUID()
    expect((await link(sales, none, a.company)).status).toBe(404)
    const quote = await newQuote(payload)
    expect((await link(sales, quote.id, none)).status).toBe(404)
    for (const bad of [undefined, '', 5, ["' OR 1=1 --"], {}]) expect((await link(sales, a.quote.id, bad as never)).status, String(bad)).toBe(400)
    expect([await companyOf(quote.id), await companyOf(a.quote.id)]).toEqual([null, a.company])
  })

  it('two Sales at once with two companies: one of them wins, the other hears its name', async () => {
    const [a, b] = [await newCompany(payload, mail, sales), await newCompany(payload, mail, sales)]
    for (let i = 0; i < 6; i++) {
      const quote = await newQuote(payload)
      const both = await Promise.all([link(sales, quote.id, a.company), link(sales2, quote.id, b.company)])
      expect(both.map((r) => r.status).sort()).toEqual([200, 409])
      expect(await companyOf(quote.id)).toBe(both[0].status === 200 ? a.company : b.company)
    }
  })

  it('while the night job deletes that company: linked before and then without a company again, or a 404; never a dead link or a lock-up', async () => {
    const gone = async () => (await q(payload, `INSERT INTO companies (name, empty_since) VALUES ($1, now() - interval '5 years') RETURNING id`, [`Empty ${crypto.randomUUID()}`]))[0].id as string
    const statuses = new Set<number>()
    for (let i = 0; i < 12; i++) {
      const [company, quote] = [await gone(), await newQuote(payload)]
      const [res] = await Promise.all([new Promise((r) => setTimeout(r, i * 2)).then(() => link(sales, quote.id, company)), deleteEmptyCompanies(payload)])
      statuses.add(res.status)
      expect(await q(payload, 'SELECT 1 FROM companies WHERE id = $1', [company])).toEqual([])
      expect(await companyOf(quote.id)).toBeNull()
    }
    for (const s of statuses) expect([200, 404]).toContain(s)
    // The job has the company and deletes it while the link waits for it.
    const [company, quote] = [await gone(), await newQuote(payload)]
    const late = await whileHeld(payload, ['SELECT 1 FROM companies WHERE id = $1 FOR UPDATE', company], () => link(sales, quote.id, company), [['DELETE FROM company_members WHERE company_id = $1', company], ['DELETE FROM companies WHERE id = $1', company]])
    expect([late.status, said(late)]).toEqual([404, 'There is no such company any more.'])
  })

  it('an old quote taken out goes the next night; while it is linked to a company somebody joined, it stays', async () => {
    const a = await newCompany(payload, mail, sales)
    await makeOld(a.quote.id)
    expect(await drawnFor(QuoteCompany, a.quote.id, 'sales')).toContain('Take this quote out')
    await deleteOldLeads(payload)
    expect(await companyOf(a.quote.id)).toBe(a.company)
    expect((await link(sales, a.quote.id, null)).status).toBe(200)
    await deleteOldLeads(payload)
    expect(await q(payload, 'SELECT 1 FROM quote_requests WHERE id = $1', [a.quote.id])).toEqual([])
  })
})

describe('an invite from a quote never makes a stranger company admin', () => {
  it('the same name (capitals and spaces do not count) or a known address: 409 with the names, nothing made, until newCompany', async () => {
    const name = `Élan ${crypto.randomUUID()} Ltd`
    const c = await newCompany(payload, mail, sales, { companyName: name })
    const count = async () => (await q(payload, 'SELECT count(*)::int AS n FROM companies'))[0].n as number
    const before = await count()
    const asks: [object, string][] = []
    asks.push([{}, (await newQuote(payload, { companyName: `  ${name.toUpperCase()} ` })).id]) // its name
    asks.push([{}, (await newQuote(payload, { email: c.member.email })).id]) // the quote's address
    asks.push([{ email: c.admin.email.toUpperCase() }, (await newQuote(payload)).id]) // the typed one
    asks.push([{ email: newEmail(), newCompany: 'true' }, (await newQuote(payload, { companyName: name })).id]) // only a real true
    for (const [more, quote] of asks) {
      const res = await fromQuote(sales, { quote, ...more })
      expect([res.status, await companyOf(quote), await count()], JSON.stringify(res.body)).toEqual([409, null, before])
      expect(said(res)).toContain(`"${name}"`)
    }
    await settle()
    expect((await fromQuote(sales, { quote: asks[0][1], newCompany: true })).status).toBe(200)
    expect(await count()).toBe(before + 1)
  })

  it('two quotes of one new company at the same moment: one company, and the other Sales gets the hint', async () => {
    for (let i = 0; i < 5; i++) {
      const companyName = `Both ${crypto.randomUUID()}`
      const [one, two] = [await newQuote(payload, { companyName }), await newQuote(payload, { companyName })]
      const both = await Promise.all([fromQuote(sales, { quote: one.id }), fromQuote(sales2, { quote: two.id })])
      expect(both.map((r) => r.status).sort()).toEqual([200, 409])
      expect(await q(payload, 'SELECT 1 FROM companies WHERE name = $1', [companyName])).toHaveLength(1)
    }
  })

  it('on a linked quote: its own address only when it is a company admin there or invited as one; a plain member has to be typed', async () => {
    const c = await newCompany(payload, mail, sales)
    const [stranger, member] = [await newQuote(payload), await newQuote(payload, { email: c.member.email })]
    for (const quote of [stranger, member]) {
      await link(sales, quote.id, c.company)
      const res = await fromQuote(sales, { quote: quote.id })
      expect([res.status, why(res)]).toEqual([400, [{ path: 'email', message: 'Type the address of the new company admin.' }]])
    }
    const waits = await waitingInvite(payload, c.admin, c.company, 'company_admin')
    const again = await newQuote(payload, { email: waits.email })
    await link(sales, again.id, c.company)
    expect((await fromQuote(sales, { quote: again.id })).body.member).toBe(waits.row)
    expect((await fromQuote(sales, { quote: stranger.id, email: newEmail() })).status).toBe(200)
  })

  it('a page that still says "no company", or a link made at that moment, invites nobody into that company', async () => {
    const c = await newCompany(payload, mail, sales)
    const quote = await newQuote(payload)
    const typed = newEmail()
    // Linked between the first look and the lock.
    const res = await whileHeld(payload, ['SELECT 1 FROM quote_requests WHERE id = $1 FOR UPDATE', quote.id], () => fromQuote(sales, { quote: quote.id, email: typed }), [
      [`UPDATE quote_requests SET company_id = '${c.company}' WHERE id = $1`, quote.id],
    ])
    expect([res.status, said(res)]).toEqual([409, 'This quote was linked to a company meanwhile. Reload the page and look before you invite anybody.'])
    // Linked long ago, but the page was opened before.
    for (const newCompany of [true, false]) expect((await fromQuote(sales, { quote: quote.id, email: typed, newCompany })).status).toBe(409)
    expect(await q(payload, 'SELECT 1 FROM company_members WHERE company_id = $1', [c.company])).toHaveLength(2)
    await settle()
    expect(mail.filter((m) => [typed, quote.email].includes(m.to))).toEqual([])
  })
})

it('a company name cannot turn the words for Sales around, or make a line of its own', async () => {
  const name = `Turned ${crypto.randomUUID()} \u202E\nPress OK`
  const c = await newCompany(payload, mail, sales, { companyName: name })
  const other = await newCompany(payload, mail, sales)
  const quote = (await newQuote(payload, { companyName: name })).id
  const hint = await fromQuote(sales, { quote })
  const linked = await link(sales, quote, c.company)
  const elsewhere = await link(sales, quote, other.company)
  const out = await link(sales, quote, null)
  expect([hint.status, linked.status, elsewhere.status, out.status]).toEqual([409, 200, 409, 200])
  for (const words of [said(hint), linked.body.message, said(elsewhere), out.body.message]) {
    expect(words).toContain(`"${name.replace(' \u202E\n', ' ')}"`)
    expect(words).not.toMatch(/[\p{Cf}\n]/u)
  }
})

describe('Sales invites for any company', () => {
  it('another company admin, who then sees that company and no other; an unknown company is a 404', async () => {
    const c = await newCompany(payload, mail, sales)
    const email = newEmail()
    const invite = (company: string, to = email) => sales.send('POST', '/company-members/invite', { company, email: to, role: 'company_admin' })
    const res = await invite(crypto.randomUUID())
    expect([res.status, said(res)]).toEqual([404, 'There is no such company any more.'])
    expect((await invite(c.company)).status).toBe(200)
    await settle()
    const joined = await accept(mail, email)
    expect((await membershipsOf(payload.db.drizzle, joined.id)).map((m) => [m.company, m.role])).toEqual([[c.company, 'company_admin']])
    const other = newEmail()
    for (let i = 0; i < 5; i++) expect((await invite(c.company, other)).status).toBe(200)
    expect((await invite(c.company, other)).status).toBe(409) // 5 an hour to one address, Sales too
  })
})

describe('an Admin takes out somebody who joined', () => {
  it('also the last company admin, at once and with one log line of ids; Sales, and an Admin without 2-step, cannot', async () => {
    const c = await newCompany(payload, mail, sales)
    const half = new Browser()
    await half.login((await (await import('./helpers')).newStaff(payload, 'admin')).email)
    for (const [who, status] of [[sales, 404], [half, 403]] as const) for (const member of [c.adminRow, c.memberRow]) expect((await who.send('POST', '/company-members/remove', { member })).status).toBe(status)
    expect(await q(payload, 'SELECT 1 FROM company_members WHERE company_id = $1', [c.company])).toHaveLength(2)
    const log = vi.spyOn(payload.logger, 'info')
    expect((await admin.send('POST', '/company-members/remove', { member: c.adminRow })).status).toBe(200)
    const lines = log.mock.calls.map(([line]) => line as unknown as Record<string, unknown>).filter((line) => line?.msg === 'an Admin took somebody out of a company')
    log.mockRestore()
    expect(lines).toEqual([{ msg: 'an Admin took somebody out of a company', by: expect.stringMatching(/^[0-9a-f-]{36}$/), account: c.admin.id, company: c.company }])
    expect(await membershipsOf(payload.db.drizzle, c.admin.id)).toEqual([])
    expect((await c.admin.send('POST', '/company-members/invite', { company: c.company, email: newEmail(), role: 'member' })).status).toBe(404)
    expect((await admin.send('POST', '/company-members/remove', { member: c.adminRow })).status).toBe(404)
    // The company's own rule stays: its last admin cannot go by themselves.
    const d = await newCompany(payload, mail, sales)
    expect((await d.admin.send('POST', '/company-members/remove', { member: d.adminRow })).status).toBe(409)
  })

  it('"Withdraw" of an Admin never takes out whoever joined a moment ago', async () => {
    const c = await newCompany(payload, mail, sales)
    expect((await admin.send('POST', '/company-members/remove', { member: c.memberRow, invite: true })).status).toBe(404)
    for (let i = 0; i < 6; i++) {
      const waits = await waitingInvite(payload, c.admin, c.company)
      const [out, joined] = await Promise.all([
        admin.send('POST', '/company-members/remove', { member: waits.row, invite: true }),
        new Browser().send('POST', '/company-members/accept', { token: linkFor(mail, waits.email), name: 'X', password: PASSWORD }),
      ])
      expect([[200, 400], [404, 200]]).toContainEqual([out.status, joined.status])
    }
  })

  it('at the same moment as a company admin removes them, or as they remove the Admin of the page: no lock-up', async () => {
    const c = await newCompany(payload, mail, sales)
    const both = await whileHeld(payload, ['SELECT 1 FROM companies WHERE id = $1 FOR UPDATE', c.company], () =>
      Promise.all([c.admin.send('POST', '/company-members/remove', { member: c.memberRow }), admin.send('POST', '/company-members/remove', { member: c.memberRow })]),
    )
    expect(both.map((r) => r.status).sort()).toEqual([200, 404])
  })
})

const lead = (who: Browser, member: string, role = 'company_admin') => who.send('POST', '/company-members/set-role', { member, role })
const rolesIn = async (company: string) =>
  Object.fromEntries((await q(payload, 'SELECT id, member_role FROM company_members WHERE company_id = $1', [company])).map((r) => [r.id, r.member_role])) as Record<string, string>
const adminsOf = async (company: string) => Object.values(await rolesIn(company)).filter((role) => role === 'company_admin').length
// Its only admin is gone; two members are left.
const noAdminLeft = async () => {
  const c = await newCompany(payload, mail, sales)
  const second = await accept(mail, (await waitingInvite(payload, c.admin, c.company)).email)
  const secondRow = (await q(payload, 'SELECT id FROM company_members WHERE account_id = $1', [second.id]))[0].id as string
  expect((await admin.send('POST', '/company-members/remove', { member: c.adminRow })).status).toBe(200)
  return { ...c, second, secondRow }
}

describe('Sales or an Admin makes a member the company admin, only while there is none', () => {
  it('Sales and an Admin with 2-step can, with one log line of ids; no other role, and nobody without 2-step', async () => {
    const { newStaff } = await import('./helpers')
    const half = async (role: 'sales' | 'admin') => {
      const browser = new Browser()
      await browser.login((await newStaff(payload, role)).email)
      return browser
    }
    const c = await noAdminLeft()
    const before = await rolesIn(c.company)
    const others = await Promise.all((['adviser', 'editor', 'builder'] as const).map((role) => staffBrowser(payload, role)))
    const stranger = await newCompany(payload, mail, sales)
    const refused: [string, Browser, number][] = [
      ['visitor', new Browser(), 401],
      ['Sales without 2-step', await half('sales'), 403],
      ['Admin without 2-step', await half('admin'), 403],
      ...others.map((browser, i): [string, Browser, number] => [`other staff ${i}`, browser, 403]),
      ['the member', c.member, 403],
      ['admin of another company', stranger.admin, 404],
      ['the former admin', c.admin, 404],
    ]
    for (const [who, browser, status] of refused) expect([who, (await lead(browser, c.memberRow)).status]).toEqual([who, status])
    expect(await rolesIn(c.company)).toEqual(before)

    for (const who of [sales, admin]) {
      const d = await noAdminLeft()
      const log = vi.spyOn(payload.logger, 'info')
      expect((await lead(who, d.memberRow)).status).toBe(200)
      const lines = log.mock.calls.map(([line]) => line as unknown as Record<string, unknown>).filter((line) => String(line?.msg).includes('company admin'))
      log.mockRestore()
      expect(lines).toEqual([{ msg: 'Sales or an Admin made a member the company admin', by: expect.stringMatching(/^[0-9a-f-]{36}$/), account: d.member.id, company: d.company }])
      expect(await rolesIn(d.company)).toEqual({ [d.memberRow]: 'company_admin', [d.secondRow]: 'member' })
      expect((await d.member.send('POST', '/company-members/invite', { company: d.company, email: newEmail(), role: 'member' })).status).toBe(200)
    }
  })

  it('never makes an admin a member, and changes no role while a company admin is there', async () => {
    const c = await newCompany(payload, mail, sales)
    const before = await rolesIn(c.company)
    for (const who of [sales, admin]) {
      for (const row of [c.adminRow, c.memberRow]) {
        const down = await lead(who, row, 'member')
        expect([down.status, said(down)]).toEqual([403, 'Only a company admin can make somebody a member.'])
        const up = await lead(who, row)
        expect([up.status, said(up)]).toEqual([409, 'This company has a company admin. Only a company admin can change a role there.'])
      }
    }
    expect(await rolesIn(c.company)).toEqual(before)
    const d = await noAdminLeft()
    expect((await lead(sales, d.memberRow, 'member')).status).toBe(403)
    expect((await lead(sales, d.memberRow, 'boss')).status).toBe(400)
    expect((await lead(sales, crypto.randomUUID())).status).toBe(404)
  })

  it('a waiting invite is refused with the next step, and a waiting admin does not count as an admin', async () => {
    const c = await newCompany(payload, mail, sales)
    const waits = await waitingInvite(payload, c.admin, c.company)
    await waitingInvite(payload, c.admin, c.company, 'company_admin')
    await admin.send('POST', '/company-members/remove', { member: c.adminRow })
    const res = await lead(sales, waits.row)
    expect([res.status, said(res)]).toEqual([409, 'This person has not joined yet. Invite the same address as company admin instead.'])
    expect((await rolesIn(c.company))[waits.row]).toBe('member')
    expect((await lead(sales, c.memberRow)).status).toBe(200)
  })

  it('two Sales at once with two members: one company admin, never two or none', async () => {
    for (let i = 0; i < 4; i++) {
      const c = await noAdminLeft()
      const both = () => Promise.all([lead(sales, c.memberRow), lead(sales2, c.secondRow)])
      const answers = i ? await both() : await whileHeld(payload, ['SELECT 1 FROM companies WHERE id = $1 FOR UPDATE', c.company], both)
      expect(answers.map((r) => r.status).sort()).toEqual([200, 409])
      expect(await adminsOf(c.company)).toBe(1)
    }
  })

  it('at the moment an invited admin joins: one company admin more, and only a role given before that', async () => {
    for (let i = 0; i < 4; i++) {
      const c = await noAdminLeft()
      const email = newEmail()
      expect((await sales.send('POST', '/company-members/invite', { company: c.company, email, role: 'company_admin' })).status).toBe(200)
      await settle()
      const [made, joined] = await Promise.all([lead(sales, c.memberRow), new Browser().send('POST', '/company-members/accept', { token: linkFor(mail, email), name: 'X', password: PASSWORD })])
      expect(joined.status).toBe(200)
      expect([200, 409]).toContain(made.status)
      expect(await adminsOf(c.company)).toBe(made.status === 200 ? 2 : 1)
    }
  })

  it('while the last admin, or the member meant, deletes the account: no lock-up, and a second press works', async () => {
    const bye = (who: Browser) => who.send('POST', '/accounts/delete', { currentPassword: PASSWORD })
    for (let i = 0; i < 4; i++) {
      const c = await newCompany(payload, mail, sales)
      const [made, gone] = await Promise.all([lead(sales, c.memberRow), bye(c.admin)])
      expect(gone.status, JSON.stringify(gone.body)).toBe(200)
      expect([200, 409]).toContain(made.status)
      if (made.status === 409) expect((await lead(sales, c.memberRow)).status).toBe(200)
      expect(await rolesIn(c.company)).toEqual({ [c.memberRow]: 'company_admin' })
      const d = await noAdminLeft()
      const [other, left] = await Promise.all([lead(sales, d.memberRow), bye(d.member)])
      expect(left.status, JSON.stringify(left.body)).toBe(200)
      expect([200, 404]).toContain(other.status)
      expect(await rolesIn(d.company)).toEqual({ [d.secondRow]: 'member' })
    }
  })

  it('inviting somebody who is in the company names the next step to Sales and Admins; a company admin reads the words of before', async () => {
    const c = await newCompany(payload, mail, sales)
    const invite = (who: Browser) => who.send('POST', '/company-members/invite', { company: c.company, email: c.member.email, role: 'company_admin' })
    const old = 'This person is in the company already.'
    expect(said(await invite(c.admin))).toBe(old)
    const there = `${old} A company admin can change their role.`
    for (const who of [sales, admin]) {
      const res = await invite(who)
      expect([res.status, said(res)]).toEqual([409, there])
    }
    await q(payload, 'DELETE FROM form_rate') // 5 an hour to one address
    expect(said(await fromQuote(sales, { quote: c.quote.id, email: c.member.email }))).toBe(there)
    await admin.send('POST', '/company-members/remove', { member: c.adminRow })
    const next = `${old} It has no company admin: press "Make company admin" beside their name on the company's page.`
    expect(said(await invite(sales))).toBe(next)
    expect(said(await fromQuote(sales, { quote: c.quote.id, email: c.member.email }))).toBe(next)
  })

  it('the button stands beside each member who joined, only while there is no company admin', async () => {
    const c = await newCompany(payload, mail, sales)
    await waitingInvite(payload, c.admin, c.company)
    for (const role of ['sales', 'admin']) expect(await drawnFor(CompanyPeople, c.company, role)).not.toContain('Make company admin')
    await admin.send('POST', '/company-members/remove', { member: c.adminRow })
    for (const role of ['sales', 'admin']) expect((await drawnFor(CompanyPeople, c.company, role)).match(/>Make company admin</g)).toHaveLength(1)
  })
})

describe('the box on the company page', () => {
  it('shows people, invites and quotes to Sales and Admin with 2-step, and nothing to anybody else', async () => {
    const c = await newCompany(payload, mail, sales)
    const waits = await waitingInvite(payload, c.admin, c.company)
    for (const what of [CompanyPeople, QuoteCompany]) {
      const id = what === CompanyPeople ? c.company : c.quote.id
      for (const role of ['adviser', 'editor', 'builder', 'teacher', 'fineanswer', null]) expect(await drawnFor(what, id, role), String(role)).toBe('')
      for (const more of [{}, { _strategy: 'local-jwt' }, { _strategy: 'totp', deactivatedAt: '2026-01-01T00:00:00Z' }, { _strategy: 'totp', collection: 'accounts' }]) expect(await drawnFor(what, id, 'admin', more), JSON.stringify(more)).toBe('')
      for (const role of ['sales', 'admin']) expect(await drawnFor(what, id, role), role).not.toBe('')
      for (const id of [undefined, 'x', crypto.randomUUID()]) expect(await drawnFor(what, id as string, 'sales'), String(id)).toBe('')
    }
    const html = await drawnFor(CompanyPeople, c.company, 'sales')
    for (const text of [c.admin.email, c.member.email, waits.email, `/admin/collections/quote-requests/${c.quote.id}`]) expect(html).toContain(text)
    expect(html).not.toContain('no company admin')
    expect(html).not.toContain('>Take out<')
    expect((await drawnFor(CompanyPeople, c.company, 'admin')).match(/>Take out</g)).toHaveLength(2)
    await admin.send('POST', '/company-members/remove', { member: c.adminRow })
    expect(await drawnFor(CompanyPeople, c.company, 'sales')).toContain('This company has no company admin.')
  })

  it('two quotes with one topic on one day differ by their time', async () => {
    const c = await newCompany(payload, mail, sales)
    const second = await newQuote(payload)
    await link(sales, second.id, c.company)
    await q(payload, `UPDATE quote_requests SET created_at = '2026-12-31T09:05:00Z' WHERE id = $1`, [c.quote.id])
    await q(payload, `UPDATE quote_requests SET created_at = '2026-12-31T14:30:00Z' WHERE id = $1`, [second.id])
    const html = await drawnFor(CompanyPeople, c.company, 'sales')
    expect(html).toMatch(/Other, Thursday 31 December 2026 at 14:30 Greenwich Mean Time \(the time in Dublin\)<.*Other, Thursday 31 December 2026 at 09:05 Greenwich Mean Time \(the time in Dublin\)</)
  })

  it('a wide list of people scrolls in its own box, which the keyboard reaches', async () => {
    const c = await newCompany(payload, mail, sales)
    expect(await drawnFor(CompanyPeople, c.company, 'sales')).toMatch(/<fieldset style="[^"]*min-width:0[^"]*">.*<div role="region" aria-label="People" tabindex="0" style="overflow-x:auto"><table/)
  })

  it('the question before taking out the last person counts the requests that go the next night, and names the open invites', async () => {
    const c = await newCompany(payload, mail, sales)
    // The question goes to the button as it is, so it is read from the props of what is drawn.
    const asks = async () => {
      const req = await createLocalReq({ user: { id: crypto.randomUUID(), role: 'admin', collection: 'users', _strategy: 'totp' } as never }, payload)
      const { props } = (await CompanyPeople({ data: { id: c.company }, payload, req }))! as unknown as { props: { people: { email: string; ask: string | null }[] } }
      return Object.fromEntries(props.people.map((p) => [p.email, p.ask]))
    }
    const first = await asks()
    expect(first[c.admin.email]).toContain('the only company admin')
    expect(first[c.member.email]).not.toMatch(/only company admin|Nobody else|invites still wait/)
    await admin.send('POST', '/company-members/remove', { member: c.memberRow })
    expect((await asks())[c.admin.email]).toContain('No request of this company is old enough')
    const more = [await newQuote(payload), await newQuote(payload), await newQuote(payload)]
    for (const quote of more) await link(sales, quote.id, c.company)
    await makeOld(more[0].id)
    expect((await asks())[c.admin.email]).toContain('1 request of this company is older')
    await makeOld(more[1].id)
    const waits = await waitingInvite(payload, c.admin, c.company)
    const over = await waitingInvite(payload, c.admin, c.company)
    await q(payload, `UPDATE company_members SET invite_expires_at = now() - interval '1 day' WHERE id = $1`, [over.row])
    await q(payload, 'UPDATE company_members SET invite_failed_at = now() WHERE id = $1', [waits.row]) // its link works all the same: the email can have arrived
    const last = await asks()
    expect(last[c.admin.email]).toContain('2 requests of this company are older')
    expect(last[c.admin.email]).toContain(waits.email)
    expect(last[c.admin.email]).not.toContain(over.email)
    expect([last[waits.email], last[over.email]]).toEqual([null, null])
    // And that is what happens.
    await admin.send('POST', '/company-members/remove', { member: c.adminRow })
    await deleteOldLeads(payload)
    expect((await q(payload, 'SELECT id FROM quote_requests WHERE company_id = $1', [c.company])).map((r) => r.id).sort()).toEqual([c.quote.id, more[2].id].sort())
  })
})

describe('the line on the quote', () => {
  const line = async (quote: string) => (await drawnFor(QuoteCompany, quote, 'sales')).replace(/<[^>]+>/g, '')
  it('none, waiting, over, joined', async () => {
    const quote = await newQuote(payload, { companyName: `Line ${crypto.randomUUID()}` })
    expect(await line(quote.id)).toContain('No company yet.')
    const { company, member } = (await fromQuote(sales, { quote: quote.id })).body as { company: string; member: string }
    await q(payload, `UPDATE company_members SET invite_expires_at = '2099-01-06T12:00:00Z' WHERE id = $1`, [member])
    expect(await line(quote.id)).toContain(': nobody joined yet, 1 invite waiting until 6 January')
    await q(payload, `UPDATE company_members SET invite_expires_at = '2026-01-05T12:00:00Z' WHERE id = $1`, [member])
    expect(await line(quote.id)).toContain(': nobody joined yet, 1 invite ended on 5 January')
    await sales.send('POST', '/company-members/resend', { member })
    await settle()
    await accept(mail, quote.email)
    expect(await line(quote.id)).toMatch(/: 1 person joined(?!,)/)
    expect(await drawnFor(QuoteCompany, quote.id, 'sales')).toContain(`/admin/collections/companies/${company}`)
  })

  it('an invite whose email failed counts as that only, never also as waiting or ended', async () => {
    const c = await newCompany(payload, mail, sales)
    const [waits, one] = [await waitingInvite(payload, c.admin, c.company), await waitingInvite(payload, c.admin, c.company)]
    await q(payload, `UPDATE company_members SET invite_expires_at = '2099-01-06T12:00:00Z' WHERE id = ANY($1)`, [[waits.row, one.row]])
    const fail = (row: string, at: string) => q(payload, 'UPDATE company_members SET invite_failed_at = $2 WHERE id = $1', [row, at])
    await fail(one.row, '2027-01-01T12:00:00Z')
    expect(await line(c.quote.id)).toContain(': 2 people joined, 1 invite waiting until 6 January, 1 invite may not have arrived (1 January)')
    const three = await waitingInvite(payload, c.admin, c.company)
    await fail(three.row, '2027-01-03T12:00:00Z')
    await q(payload, `UPDATE company_members SET invite_expires_at = '2026-01-05T12:00:00Z' WHERE id = $1`, [three.row])
    expect(await line(c.quote.id)).toMatch(/: 2 people joined, 1 invite waiting until 6 January, 2 invites may not have arrived \(3 January\)(?!,)/)
    const people = await drawnFor(CompanyPeople, c.company, 'sales')
    for (const day of ['1 January', '3 January']) expect(people).toContain(`>The invite email may not have arrived (${day}). If the address is right, send a new link. If not, withdraw this invite and invite the right address.</td>`)
    expect(people.match(/Invited until/g)).toHaveLength(1)
    expect(people).not.toContain('the invite ended on')
  })

  it('a hostile name in the hint stays text', async () => {
    const name = `<img src=x onerror=alert(1)>"'${crypto.randomUUID()}\u202E`
    const c = await newCompany(payload, mail, sales, { companyName: name })
    const html = await drawnFor(QuoteCompany, (await newQuote(payload, { companyName: name })).id, 'sales')
    expect(html).toContain(`/admin/collections/companies/${c.company}`)
    expect(html).toContain('&lt;img src=x')
    expect(html).not.toMatch(/<img|\u202E/)
    const search = await newQuote(payload, { companyName: "x' OR 1=1 --" })
    expect(await drawnFor(QuoteCompany, search.id, 'sales')).not.toContain('We may have')
  })
})

it('a quote is found by the name of its contact, and "Company members" is in no menu', async () => {
  const { id } = await newQuote(payload)
  const name = `Contact ${crypto.randomUUID()}`
  await q(payload, 'UPDATE quote_requests SET contact_name = $2 WHERE id = $1', [id, name])
  const fields = payload.collections['quote-requests'].config.admin.listSearchableFields!
  const found = await sales.send('GET', `/quote-requests?${new URLSearchParams(fields.map((f, i) => [`where[or][${i}][${f}][like]`, name]))}`)
  expect(found.body.docs.map((d: { id: string }) => d.id)).toEqual([id])
  expect(payload.collections['company-members'].config.admin.hidden).toBe(true)
})
