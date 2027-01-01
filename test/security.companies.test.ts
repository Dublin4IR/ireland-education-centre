import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { a11yProblems } from './a11y'
import { ask, htmlOf } from './accountPages.helpers'
import { fakeMail, newAccount, newEmail, PASSWORD, settle, waiting } from './accounts.helpers'
import { staffBrowser, whileHeld } from './applications.helpers'
import { accept, linkFor, newCompany, newQuote, q, waitingInvite, type Person } from './companies.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { deletePerson } from '../src/accounts/deletePerson'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

const STAFF = ['admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const
type Who = 'anonymous' | (typeof STAFF)[number] | 'admin without 2-step' | 'student' | 'member' | 'other company admin' | 'company admin'

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let people: Record<Who, Browser>
let a: Awaited<ReturnType<typeof newCompany>>
let b: Awaited<ReturnType<typeof newCompany>>
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent' // payload-totp logs an error per request: Next's cookies() needs a running server
  const staff = Object.fromEntries(await Promise.all(STAFF.map(async (role) => [role, await staffBrowser(payload, role)])))
  const half = new Browser()
  await half.login((await newStaff(payload, 'admin')).email)
  const student = new Browser()
  const { email } = await newAccount(payload)
  await student.send('POST', '/accounts/login', { email, password: PASSWORD })
  a = await newCompany(payload, mail, staff.sales, { companyName: 'Company A' })
  b = await newCompany(payload, mail, staff.sales, { companyName: 'Company B' })
  people = { anonymous: new Browser(), ...staff, 'admin without 2-step': half, student, member: a.member, 'other company admin': b.admin, 'company admin': a.admin } as Record<Who, Browser>
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(async () => {
  mail.length = waiting.length = 0
  await q(payload, 'DELETE FROM form_rate') // the shared company admins send more than 20 invites in this file; the limit has its own test
})

const rowsOf = (company: string) =>
  q(payload, 'SELECT id, account_id, member_role, invite_email, invite_token_hash, invite_expires_at FROM company_members WHERE company_id = $1 ORDER BY id', [company])

describe('every endpoint, as every role', () => {
  // What each one answers when it is not theirs. The success of the allowed ones is in integration.companies.test.ts and below.
  const refused = (who: Who, endpoint: string): number => {
    if (who === 'anonymous') return 401
    if (who === 'other company admin') return ['invite-from-quote', 'link-quote'].includes(endpoint) ? 403 : 404
    return 403
  }
  const ALLOWED: Record<string, Who[]> = {
    'invite-from-quote': ['admin', 'sales'],
    'link-quote': ['admin', 'sales'],
    invite: ['admin', 'sales', 'company admin'],
    resend: ['admin', 'sales', 'company admin'],
    remove: ['admin', 'sales', 'company admin'], // staff: a waiting invite (below); an Admin also who joined (security.salesDesk.test.tsx)
    'set-role': ['company admin'], // staff: only a first company admin, never "member" (security.salesDesk.test.tsx)
  }

  it('each refused caller changes nothing and gets its answer; each allowed one is let through', async () => {
    const pending = await waitingInvite(payload, a.admin, a.company)
    const bodies: Record<string, () => Promise<object>> = {
      'invite-from-quote': async () => ({ quote: (await newQuote(payload)).id }),
      'link-quote': async () => ({ quote: (await newQuote(payload)).id, company: a.company }),
      invite: async () => ({ company: a.company, email: newEmail(), role: 'company_admin' }),
      resend: async () => ({ member: pending.row }),
      remove: async () => ({ member: (await waitingInvite(payload, a.admin, a.company)).row }),
      'set-role': async () => ({ member: a.memberRow, role: 'member' }),
    }
    for (const [endpoint, allowed] of Object.entries(ALLOWED)) {
      for (const who of Object.keys(people) as Who[]) {
        await q(payload, 'DELETE FROM form_rate') // 10 invites an hour for one admin
        const body = await bodies[endpoint]()
        const before = await rowsOf(a.company)
        const res = await people[who].send('POST', `/company-members/${endpoint}`, body)
        if (allowed.includes(who)) {
          expect(res.status, `${endpoint} as ${who}: ${JSON.stringify(res.body)}`).toBe(200)
        } else {
          expect(res.status, `${endpoint} as ${who}`).toBe(refused(who, endpoint))
          expect(await rowsOf(a.company), `${endpoint} as ${who}`).toEqual(before)
        }
        await settle()
      }
    }
  })

  it('a member cannot invite, renew, remove or promote, not even themselves', async () => {
    const { member, memberRow, company } = a
    expect((await member.send('POST', '/company-members/set-role', { member: memberRow, role: 'company_admin' })).status).toBe(403)
    expect((await member.send('POST', '/company-members/remove', { member: memberRow })).status).toBe(403)
    expect((await member.send('POST', '/company-members/invite', { company, email: newEmail(), role: 'company_admin' })).status).toBe(403)
    expect(await q(payload, 'SELECT member_role FROM company_members WHERE id = $1', [memberRow])).toEqual([{ member_role: 'member' }])
  })

  it('an admin of another company gets the same answer for a real id of company A as for an unknown one', async () => {
    const unknown = crypto.randomUUID()
    for (const path of ['remove', 'resend']) {
      const real = await b.admin.send('POST', `/company-members/${path}`, { member: a.memberRow })
      const none = await b.admin.send('POST', `/company-members/${path}`, { member: unknown })
      expect([real.status, real.body]).toEqual([none.status, none.body])
    }
    const real = await b.admin.send('POST', '/company-members/invite', { company: a.company, email: newEmail(), role: 'member' })
    const none = await b.admin.send('POST', '/company-members/invite', { company: unknown, email: newEmail(), role: 'member' })
    expect([real.status, real.body]).toEqual([none.status, none.body])
  })

  it('a removed person can no longer act for the company, though still signed in', async () => {
    const c = await newCompany(payload, mail, people.sales)
    expect((await c.admin.send('POST', '/company-members/set-role', { member: c.memberRow, role: 'company_admin' })).status).toBe(200)
    expect((await c.admin.send('POST', '/company-members/remove', { member: c.memberRow })).status).toBe(200)
    expect((await c.member.send('POST', '/company-members/invite', { company: c.company, email: newEmail(), role: 'member' })).status).toBe(404)
    expect((await c.member.send('GET', '/accounts/me')).body.user.id).toBe(c.member.id)
  })

  it('a request from a page made for another person is refused (the page id header)', async () => {
    const body = JSON.stringify({ company: a.company, email: newEmail(), role: 'member' })
    const other = await a.admin.fetch('POST', '/company-members/invite', body, { 'x-iec-student': a.member.id })
    expect(other.status).toBe(403)
    expect((await a.admin.fetch('POST', '/company-members/invite', body, { 'x-iec-student': a.admin.id })).status).toBe(200)
  })

  it('company invites are limited to 10 an hour per company admin, whoever they go to', async () => {
    const c = await newCompany(payload, mail, people.sales) // 1 used: the member's invite
    const invite = async () => (await c.admin.send('POST', '/company-members/invite', { company: c.company, email: newEmail(), role: 'member' })).status
    for (let i = 0; i < 8; i++) expect(await invite()).toBe(200)
    const pending = await q(payload, 'SELECT id FROM company_members WHERE company_id = $1 AND account_id IS NULL LIMIT 1', [c.company])
    expect((await c.admin.send('POST', '/company-members/resend', { member: pending[0].id })).status).toBe(200) // the tenth
    expect((await c.admin.send('POST', '/company-members/resend', { member: pending[0].id })).status).toBe(429)
    expect(await invite()).toBe(429)
  })
})

describe('Sales and Admin withdraw a waiting invite', () => {
  it('only one nobody has joined with: a joined person, the last admin included, stays', async () => {
    const pending = await waitingInvite(payload, a.admin, a.company)
    for (const row of [a.adminRow, a.memberRow, crypto.randomUUID()]) {
      const before = await rowsOf(a.company)
      expect((await people.sales.send('POST', '/company-members/remove', { member: row })).status, row).toBe(404)
      expect(await rowsOf(a.company)).toEqual(before)
    }
    expect((await people.admin.send('POST', '/company-members/remove', { member: pending.row })).status).toBe(200)
    expect(await q(payload, 'SELECT 1 FROM company_members WHERE id = $1', [pending.row])).toEqual([])
    expect((await new Browser().send('POST', '/company-members/accept', { token: linkFor(mail, pending.email), name: 'X', password: PASSWORD })).status).toBe(400)
  })

  it('a withdraw and an accept at the same moment: one of them wins whole', async () => {
    const pending = await waitingInvite(payload, a.admin, a.company)
    const [out, joined] = await Promise.all([
      people.sales.send('POST', '/company-members/remove', { member: pending.row }),
      new Browser().send('POST', '/company-members/accept', { token: linkFor(mail, pending.email), name: 'X', password: PASSWORD }),
    ])
    const rows = await q(payload, 'SELECT account_id FROM company_members WHERE id = $1', [pending.row])
    if (out.status === 200) expect([joined.status, rows]).toEqual([400, []])
    else expect([out.status, joined.status, rows.length, rows[0]?.account_id === null]).toEqual([404, 200, 1, false])
  })
})

// Every path takes its locks in one order (src/companies/endpoints.ts). The other order makes Postgres end one of the two
// after a second with an error, which the person sees as a 500.
describe('two things at once in one company never lock each other up', () => {
  // Holds the company until both wait: `first` in front of `second`.
  const inTurn = <A, B>(company: string, first: () => Promise<A>, second: () => Promise<B>) =>
    whileHeld(payload, ['SELECT 1 FROM companies WHERE id = $1 FOR UPDATE', company], () => Promise.all([first(), new Promise((r) => setTimeout(r, 200)).then(second)]), [['SELECT pg_sleep($1::float)', '0.6']])
  const open = (token: string, body: object = { name: 'X', password: PASSWORD }) => new Browser().send('POST', '/company-members/accept', { token, ...body })

  it('sending an invite again while it is being accepted: joined once, or a new link that works', async () => {
    for (let i = 0; i < 24; i++) {
      const quote = await newQuote(payload) // the first company admin: the company has no main contact yet
      const made = await people.sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id })
      await settle()
      const { company, member } = made.body as { company: string; member: string }
      const again = () => people.sales.send('POST', '/company-members/resend', { member })
      const token = linkFor(mail, quote.email)
      const [joined, sent] = i < 2 ? await inTurn(company, () => open(token), again) : await Promise.all([open(token), new Promise((r) => setTimeout(r, i * 4)).then(again)])
      await settle()
      expect([[200, 404], [400, 200]]).toContainEqual([joined.status, sent.status])
      if (joined.status === 400) expect((await open(linkFor(mail, quote.email))).status).toBe(200)
      expect(await q(payload, 'SELECT member_role FROM company_members WHERE company_id = $1 AND account_id IS NOT NULL', [company])).toEqual([{ member_role: 'company_admin' }])
      expect(await q(payload, 'SELECT count(*)::int AS n FROM accounts WHERE email = $1', [quote.email])).toEqual([{ n: 1 }])
    }
  })

  it('one link opened twice at the same moment: one joins, the other is told the link is over', async () => {
    for (let i = 0; i < 6; i++) {
      const pending = await waitingInvite(payload, a.admin, a.company)
      const token = linkFor(mail, pending.email)
      const answers = await Promise.all([open(token), open(token)])
      expect(answers.map((r) => r.status).sort()).toEqual([200, 400])
      expect(answers.find((r) => r.status === 400)!.body.errors[0].message).toBe('This link does not work any more. If you have joined already, sign in. If not, ask for a new invite.')
    }
  })

  // Both links are read before either account is made, so the second meets the first one's account in the database.
  it('two invites to one new address accepted at the same moment: one joins, the other is told to open its link again, which works', async () => {
    const email = newEmail()
    const links: string[] = []
    for (const c of [a, b]) {
      expect((await c.admin.send('POST', '/company-members/invite', { company: c.company, email, role: 'member' })).status).toBe(200)
      await settle()
      links.push(linkFor(mail, email))
    }
    const real = payload.create
    const spy = vi.spyOn(payload, 'create').mockImplementationOnce((async (args: Parameters<typeof real>[0]) => {
      expect((await open(links[1])).status).toBe(200)
      return real.call(payload, args)
    }) as never)
    const late = await open(links[0])
    spy.mockRestore()
    expect([late.status, late.body.errors[0].message]).toEqual([409, 'This address has an account already. Open the link again to join, then sign in with your own password.'])
    expect((await open(links[0], {})).body).toMatchObject({ signedIn: false })
    expect(await q(payload, 'SELECT count(*)::int AS n FROM company_members m JOIN accounts a ON a.id = m.account_id WHERE a.email = $1', [email])).toEqual([{ n: 2 }])
  })

  // As a plain member of a company that has its main contact: nothing after the lock would wait by itself.
  it('accepting an invite waits for whoever holds the company', async () => {
    const pending = await waitingInvite(payload, a.admin, a.company)
    const joined = await whileHeld(payload, ['SELECT 1 FROM companies WHERE id = $1 FOR UPDATE', a.company], () => open(linkFor(mail, pending.email)))
    expect(joined.status).toBe(200)
  })

  it('Sales and a company admin inviting the same new address', async () => {
    const c = await newCompany(payload, mail, people.sales)
    const email = newEmail()
    const answers = await inTurn(
      c.company,
      () => c.admin.send('POST', '/company-members/invite', { company: c.company, email, role: 'member' }),
      () => people.sales.send('POST', '/company-members/invite-from-quote', { quote: c.quote.id, email }),
    )
    expect(answers.map((r) => r.status)).toEqual([200, 200])
    expect(await q(payload, 'SELECT member_role FROM company_members WHERE company_id = $1 AND invite_email = $2', [c.company, email])).toEqual([{ member_role: 'company_admin' }])
  })

  it('an admin removing another admin while that person deletes their account: gone once, whoever is first', async () => {
    const c = await newCompany(payload, mail, people.sales)
    await c.admin.send('POST', '/company-members/set-role', { member: c.memberRow, role: 'company_admin' })
    const [removed, deleted] = await inTurn(c.company, () => c.member.send('POST', '/company-members/remove', { member: c.adminRow }), () => deletePerson(payload, c.admin.id))
    expect(deleted).toBe(true)
    expect([200, 404]).toContain(removed.status) // 404: the person had gone already
    expect(await q(payload, 'SELECT account_id FROM company_members WHERE company_id = $1', [c.company])).toEqual([{ account_id: c.member.id }])
  })

  it('a former main contact who joins again while the account is being deleted; and one whose account just went', async () => {
    const c = await newCompany(payload, mail, people.sales)
    await c.admin.send('POST', '/company-members/set-role', { member: c.memberRow, role: 'company_admin' })
    expect((await c.member.send('POST', '/company-members/remove', { member: c.adminRow })).status).toBe(200)
    const invited = async () => {
      expect((await c.member.send('POST', '/company-members/invite', { company: c.company, email: c.admin.email, role: 'member' })).status).toBe(200)
      await settle()
      return linkFor(mail, c.admin.email)
    }
    const token = await invited()
    const [joined, deleted] = await inTurn(c.company, () => open(token, {}), () => deletePerson(payload, c.admin.id))
    expect([joined.status, deleted]).toEqual([200, true])
    expect(await q(payload, 'SELECT 1 FROM company_members WHERE account_id = $1', [c.admin.id])).toEqual([])

    await accept(mail, (await waitingInvite(payload, c.member, c.company)).email) // someone else, whose account goes while they join
    const [{ id, email }] = await q(payload, `SELECT a.id, a.email FROM accounts a JOIN company_members m ON m.account_id = a.id WHERE m.company_id = $1 AND m.member_role = 'member'`, [c.company])
    const other = await newCompany(payload, mail, people.sales)
    await other.admin.send('POST', '/company-members/invite', { company: other.company, email, role: 'member' })
    await settle()
    const link = linkFor(mail, email)
    const late = await whileHeld(payload, ['SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', id], () => open(link, {}), [['DELETE FROM company_members WHERE account_id = $1', id], ['DELETE FROM accounts WHERE id = $1', id]])
    expect(late.status).toBe(409)
    expect((await open(link)).status).toBe(200) // as a new person
  })
})

describe('the last company admin', () => {
  it('cannot remove or demote themselves; a waiting admin invite does not count', async () => {
    const c = await newCompany(payload, mail, people.sales)
    await waitingInvite(payload, c.admin, c.company, 'company_admin')
    expect((await c.admin.send('POST', '/company-members/remove', { member: c.adminRow })).status).toBe(409)
    expect((await c.admin.send('POST', '/company-members/set-role', { member: c.adminRow, role: 'member' })).status).toBe(409)
    expect(await q(payload, 'SELECT member_role FROM company_members WHERE id = $1', [c.adminRow])).toEqual([{ member_role: 'company_admin' }])
    // With a second admin who has joined, either may step down.
    expect((await c.admin.send('POST', '/company-members/set-role', { member: c.memberRow, role: 'company_admin' })).status).toBe(200)
    expect((await c.admin.send('POST', '/company-members/set-role', { member: c.adminRow, role: 'member' })).status).toBe(200)
    expect((await c.member.send('POST', '/company-members/remove', { member: c.memberRow })).status).toBe(409)
  })

  const twoAdmins = async () => {
    const c = await newCompany(payload, mail, people.sales)
    expect((await c.admin.send('POST', '/company-members/set-role', { member: c.memberRow, role: 'company_admin' })).status).toBe(200)
    return c
  }
  const admins = async (company: string) =>
    (await q(payload, `SELECT count(*)::int AS n FROM company_members WHERE company_id = $1 AND member_role = 'company_admin' AND account_id IS NOT NULL`, [company]))[0].n

  it('two admins who remove each other at the same moment end with one admin', async () => {
    const c = await twoAdmins()
    // Both wait on the company row, then go one after the other.
    const answers = await whileHeld(payload, ['SELECT 1 FROM companies WHERE id = $1 FOR UPDATE', c.company], () =>
      Promise.all([c.admin.send('POST', '/company-members/remove', { member: c.memberRow }), c.member.send('POST', '/company-members/remove', { member: c.adminRow })]),
    )
    expect(answers.map((r) => r.status).sort()).toEqual([200, 404])
    expect(await admins(c.company)).toBe(1)
  })

  it('two admins who demote each other at the same moment end with one admin, also without a forced wait', async () => {
    const c = await twoAdmins()
    const answers = await whileHeld(payload, ['SELECT 1 FROM companies WHERE id = $1 FOR UPDATE', c.company], () =>
      Promise.all([c.admin.send('POST', '/company-members/set-role', { member: c.memberRow, role: 'member' }), c.member.send('POST', '/company-members/set-role', { member: c.adminRow, role: 'member' })]),
    )
    expect(answers.map((r) => r.status).sort()).toEqual([200, 403])
    expect(await admins(c.company)).toBe(1)
    for (let i = 0; i < 5; i++) {
      const d = await twoAdmins()
      await Promise.all([d.admin.send('POST', '/company-members/remove', { member: d.memberRow }), d.member.send('POST', '/company-members/remove', { member: d.adminRow })])
      expect(await admins(d.company)).toBe(1)
    }
  })
})

describe('invite links', () => {
  const tryLink = (token: string, body: object = { name: 'X', password: PASSWORD }) => new Browser().send('POST', '/company-members/accept', { token, ...body })

  it('an expired link is refused, and a new one works', async () => {
    const { email, row } = await waitingInvite(payload, a.admin, a.company)
    await q(payload, `UPDATE company_members SET invite_expires_at = now() - interval '1 second' WHERE id = $1`, [row])
    expect((await tryLink(linkFor(mail, email))).status).toBe(400)
    expect(await htmlOf(new Browser(), `/account/company/accept?token=${linkFor(mail, email)}`)).toContain('does not work any more')
    expect((await a.admin.send('POST', '/company-members/resend', { member: row })).status).toBe(200)
    await settle()
    expect((await tryLink(linkFor(mail, email))).status).toBe(200)
  })

  it('the page says who is signed in on this browser, and accepting does sign them out', async () => {
    const { email } = await waitingInvite(payload, a.admin, a.company)
    const path = `/account/company/accept?token=${linkFor(mail, email)}`
    expect(await htmlOf(new Browser(), path)).not.toContain('signed in on this browser')
    for (const who of ['student', 'member', 'sales'] as Who[]) {
      const html = await htmlOf(people[who], path)
      expect(html, who).toContain('signed in on this browser as')
      expect(html, who).toContain('Accepting signs you out')
    }
    // An existing company account joining: no new session, the old one's cookie is cleared.
    const c = await newCompany(payload, mail, people.sales)
    expect((await c.admin.send('POST', '/company-members/invite', { company: c.company, email: a.member.email, role: 'member' })).status).toBe(200)
    await settle()
    const someoneElse = new Browser()
    expect((await someoneElse.send('POST', '/accounts/login', { email: (await newAccount(payload)).email, password: PASSWORD })).status).toBe(200)
    const res = await someoneElse.fetch('POST', '/company-members/accept', JSON.stringify({ token: linkFor(mail, a.member.email) }))
    expect(res.status).toBe(200)
    const cookie = res.headers.get('set-cookie')!
    expect(cookie).toMatch(/^payload-token=;/)
    expect(Date.parse(cookie.match(/Expires=([^;]+)/)![1])).toBeLessThanOrEqual(Date.now())
    expect((await someoneElse.send('GET', '/accounts/me')).body.user).toBeNull()
  })

  it('an unconfirmed student account at the address is not "an account" on the page', async () => {
    const { email } = await newAccount(payload, { _verified: false })
    expect((await a.admin.send('POST', '/company-members/invite', { company: a.company, email, role: 'member' })).status).toBe(200)
    await settle()
    const html = await htmlOf(new Browser(), `/account/company/accept?token=${linkFor(mail, email)}`)
    expect(html).not.toContain('has an account already')
    expect(html).toContain('Your name')
    await q(payload, 'UPDATE accounts SET _verified = true WHERE email = $1', [email])
    expect(await htmlOf(new Browser(), `/account/company/accept?token=${linkFor(mail, email)}`)).toContain('has a student account')
  })

  it('a used link is refused, also after a password was set with it, and used twice at once it works once', async () => {
    const { email } = await waitingInvite(payload, a.admin, a.company)
    const token = linkFor(mail, email)
    expect((await tryLink(token, { name: 'X', password: PASSWORD })).status).toBe(200)
    expect((await tryLink(token, { name: 'X', password: 'another-password-34' })).status).toBe(400)
    expect((await tryLink(token, {})).status).toBe(400)
    expect((await new Browser().send('POST', '/accounts/login', { email, password: PASSWORD })).status).toBe(200) // unchanged

    const twice = await waitingInvite(payload, a.admin, a.company)
    const link = linkFor(mail, twice.email)
    const both = await Promise.all([tryLink(link), tryLink(link)])
    expect(both.map((r) => r.status).sort()).toEqual([200, 400])
    expect(await q(payload, 'SELECT count(*)::int AS n FROM accounts WHERE email = $1', [twice.email])).toEqual([{ n: 1 }])
  })

  it('a link that is over reads the same for everybody, account or not, and offers to sign in', async () => {
    const joinedEmail = (await waitingInvite(payload, a.admin, a.company)).email
    const used = linkFor(mail, joinedEmail)
    await accept(mail, joinedEmail)
    const gone = await waitingInvite(payload, a.admin, a.company)
    const withdrawn = linkFor(mail, gone.email)
    expect((await a.admin.send('POST', '/company-members/remove', { member: gone.row })).status).toBe(200)
    const tokens = [used, withdrawn, 'never-a-link']
    const pages = await Promise.all(tokens.map((token) => htmlOf(new Browser(), `/account/company/accept?token=${token}`)))
    expect(new Set(pages).size).toBe(1)
    expect(pages[0]).toContain('If you have joined already, sign in.')
    expect(pages[0]).toMatch(/<a href="\/account\/sign-in">Sign in<\/a>/)
    const answers = await Promise.all(tokens.map((token) => new Browser().send('POST', '/company-members/accept', { token, name: 'X', password: PASSWORD })))
    expect(new Set(answers.map((r) => JSON.stringify([r.status, r.body.errors[0].message]))).size).toBe(1)
  })

  it('a replaced link is refused: by a resend, by inviting the address again, or by Sales inviting from the quote again', async () => {
    const { email, row } = await waitingInvite(payload, a.admin, a.company)
    const first = linkFor(mail, email)
    await a.admin.send('POST', '/company-members/resend', { member: row })
    await settle()
    const second = linkFor(mail, email)
    await a.admin.send('POST', '/company-members/invite', { company: a.company, email, role: 'member' })
    await settle()
    const third = linkFor(mail, email)
    expect(new Set([first, second, third]).size).toBe(3)
    for (const old of [first, second]) expect((await tryLink(old)).status).toBe(400)
    expect((await tryLink(third)).status).toBe(200)
  })

  it('a link that runs out between the page check and the claim is refused all the same', async () => {
    const { email, row } = await waitingInvite(payload, a.admin, a.company)
    const look = payload.db.findOne.bind(payload.db)
    // The account lookup sits between the two: the invite expires right there.
    const spy = vi.spyOn(payload.db, 'findOne').mockImplementationOnce(async (args) => {
      await q(payload, `UPDATE company_members SET invite_expires_at = now() - interval '1 second' WHERE id = $1`, [row])
      return look(args)
    })
    try {
      expect((await tryLink(linkFor(mail, email))).status).toBe(400)
    } finally {
      spy.mockRestore()
    }
    expect(await q(payload, 'SELECT count(*)::int AS n FROM accounts WHERE email = $1', [email])).toEqual([{ n: 0 }])
  })

  it('a removed invite is refused', async () => {
    const { email, row } = await waitingInvite(payload, a.admin, a.company)
    expect((await a.admin.send('POST', '/company-members/remove', { member: row })).status).toBe(200)
    expect((await tryLink(linkFor(mail, email))).status).toBe(400)
  })

  it('hostile tokens and bodies are refused the same way and change nothing', async () => {
    const before = await q(payload, 'SELECT count(*)::int AS n FROM company_members')
    for (const token of ["' OR 1=1 --", '', 'a'.repeat(100_000), null, 7, ['x'], { $ne: '' }]) {
      const res = await new Browser().send('POST', '/company-members/accept', { token, name: 'X', password: PASSWORD })
      expect(res.status, String(token)).toBe(400)
    }
    expect(await q(payload, 'SELECT count(*)::int AS n FROM company_members')).toEqual(before)
  })

  it('extra fields in the accept body are ignored: the account is a company one, the role the invited one', async () => {
    const { email } = await waitingInvite(payload, a.admin, a.company)
    const res = await tryLink(linkFor(mail, email), { name: 'X', password: PASSWORD, kind: 'student', _verified: false, memberRole: 'company_admin', role: 'company_admin', company: b.company, email: 'other@test.invalid' })
    expect(res.status).toBe(200)
    expect(await q(payload, 'SELECT a.kind, a._verified, m.member_role, m.company_id FROM accounts a JOIN company_members m ON m.account_id = a.id WHERE a.email = $1', [email])).toEqual([
      { kind: 'company', _verified: true, member_role: 'member', company_id: a.company },
    ])
  })

  it('the email holds nothing anyone typed: no company name, no person', async () => {
    const quote = await newQuote(payload, { companyName: '<b>Evil</b> Ltd https://evil.invalid' })
    await people.sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id })
    await settle()
    const [sent] = mail
    expect(sent.html).not.toMatch(/Evil|evil\.invalid|Sam Test/)
    expect(sent.subject).toBe('You are invited to a company account')
  })
})

describe('hostile input', () => {
  it('fields are checked: email, role, ids', async () => {
    const send = (path: string, body: object) => a.admin.send('POST', `/company-members/${path}`, body)
    for (const email of ['not-an-email', 'a@b.c\r\nBcc: x@test.invalid', `${'a'.repeat(250)}@b.cd`, '', null, ['a@test.invalid']]) {
      expect((await send('invite', { company: a.company, email, role: 'member' })).status, String(email)).toBe(400)
    }
    for (const role of ['owner', 'COMPANY_ADMIN', '', null, ['member'], { $ne: 'x' }]) {
      expect((await send('invite', { company: a.company, email: newEmail(), role })).status, String(role)).toBe(400)
      expect((await send('set-role', { member: a.memberRow, role })).status, String(role)).toBe(400)
    }
    for (const id of ['not-a-uuid', "' OR 1=1 --", '', null, 5, [a.memberRow]]) {
      for (const path of ['remove', 'resend', 'set-role']) expect((await send(path, { member: id, role: 'member' })).status, `${path} ${String(id)}`).toBe(400)
      expect((await send('invite', { company: id, email: newEmail(), role: 'member' })).status).toBe(400)
      expect((await people.sales.send('POST', '/company-members/invite-from-quote', { quote: id })).status).toBe(400)
    }
    expect((await people.sales.send('POST', '/company-members/invite-from-quote', { quote: crypto.randomUUID() })).status).toBe(404)
    expect((await people.sales.send('POST', '/company-members/invite-from-quote', { quote: a.quote.id, email: 'bad' })).status).toBe(400)
  })

  it('names with control characters are refused; other text is shown as text', async () => {
    const { email } = await waitingInvite(payload, a.admin, a.company)
    const token = linkFor(mail, email)
    for (const name of ['', ' ', 'a\u0000b', 'a\nb', 'x'.repeat(101), null]) {
      expect((await new Browser().send('POST', '/company-members/accept', { token, name, password: PASSWORD })).status, JSON.stringify(name)).toBe(400)
    }
    const hostile = '<img src=x onerror=alert(1)> \u202Egnp.exe'
    await accept(mail, email, { name: hostile })
    const html = await htmlOf(a.admin, `/account/company/members?company=${a.company}`)
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it("the company's name and IEC's note show as text on the company pages", async () => {
    const c = await newCompany(payload, mail, people.sales, { companyName: '<script>alert(1)</script> & "Co"' })
    const note = '<script>alert(2)</script>\nSecond line'
    const patched = await people.sales.send('PATCH', `/quote-requests/${c.quote.id}`, { companyNote: note, status: 'contacted' })
    expect(patched.status).toBe(200)
    expect((await people.sales.send('PATCH', `/quote-requests/${c.quote.id}`, { companyNote: 'x'.repeat(2001) })).status).toBe(400)
    const home = await htmlOf(c.admin, '/account/company')
    expect(home).not.toContain('<script>')
    expect(home).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Co&quot;')
    expect(home).toContain('&lt;script&gt;alert(2)&lt;/script&gt;')
    expect(home).toContain('In contact')
    const quote = await newQuote(payload, { companyName: '<script>alert(3)</script>' })
    await people.sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id })
    await settle()
    const page = await htmlOf(new Browser(), `/account/company/accept?token=${linkFor(mail, quote.email)}`)
    expect(page).not.toContain('<script>alert(3)')
    expect(page).toContain('&lt;script&gt;alert(3)&lt;/script&gt;')
  })
})

describe("Payload's own routes", () => {
  it('only Sales and Admin with 2-step read companies and members; the invite hash is never shown', async () => {
    for (const who of Object.keys(people) as Who[]) {
      for (const path of ['/companies', '/company-members', '/quote-requests']) {
        const res = await people[who].send('GET', `${path}?limit=100`)
        const allowed = who === 'sales' || who === 'admin'
        expect(res.status === 200 && res.body.docs.length > 0, `${path} as ${who}`).toBe(allowed)
      }
    }
    const { body } = await people.admin.send('GET', `/company-members?where[company][equals]=${a.company}&limit=100`)
    expect(body.docs.length).toBeGreaterThan(0)
    for (const doc of body.docs) expect(Object.keys(doc)).not.toContain('inviteTokenHash')
    const filtered = await people.admin.send('GET', '/company-members?where[inviteTokenHash][exists]=true')
    expect(filtered.status === 200 ? filtered.body.docs.length : 0).toBe(0)
  })

  it('nobody writes members through them; Sales and Admin change only a company name and its switches', async () => {
    for (const who of Object.keys(people) as Who[]) {
      const browser = people[who]
      expect((await browser.send('PATCH', `/company-members/${a.memberRow}`, { memberRole: 'company_admin' })).status, who).not.toBe(200)
      expect((await browser.send('DELETE', `/company-members/${a.memberRow}`)).status, who).not.toBe(200)
      expect((await browser.send('DELETE', `/companies/${a.company}`)).status, who).not.toBe(200)
      expect((await browser.send('POST', '/company-members', { company: a.company, account: a.member.id, memberRole: 'company_admin' })).status, who).not.toBe(200)
      expect((await browser.send('POST', '/companies', { name: 'New' })).status, who).not.toBe(201)
      const patched = await browser.send('PATCH', `/companies/${b.company}`, { trusted: true })
      expect(patched.status === 200, `trusted as ${who}`).toBe(who === 'sales' || who === 'admin')
      await q(payload, 'UPDATE companies SET trusted = false WHERE id = $1', [b.company])
    }
    expect(await q(payload, 'SELECT member_role FROM company_members WHERE id = $1', [a.memberRow])).toEqual([{ member_role: 'member' }])
    const [before] = await q(payload, 'SELECT main_contact_account_id, created_at FROM companies WHERE id = $1', [a.company])
    await people.sales.send('PATCH', `/companies/${a.company}`, { mainContactAccount: a.member.id, createdAt: '2000-01-01T00:00:00.000Z' })
    expect((await q(payload, 'SELECT main_contact_account_id, created_at FROM companies WHERE id = $1', [a.company]))[0]).toEqual(before)
    await people.sales.send('PATCH', `/quote-requests/${a.quote.id}`, { company: b.company })
    expect(await q(payload, 'SELECT company_id FROM quote_requests WHERE id = $1', [a.quote.id])).toEqual([{ company_id: a.company }])
  })

  it('GraphQL gives company people nothing either', async () => {
    const seen = await people.sales.graphql(`{ Companies(where: { id: { equals: "${a.company}" } }) { docs { id name } } }`)
    expect(JSON.stringify(seen.data)).toContain(a.company) // the query names are real
    for (const who of ['company admin', 'member', 'student', 'anonymous'] as Who[]) {
      const { data } = await people[who].graphql('{ Companies { docs { id name } } CompanyMembers { docs { id } } QuoteRequests { docs { id } } }')
      expect(JSON.stringify(data ?? {}), who).not.toMatch(/"id"/)
    }
  })
})

describe('the company pages', () => {
  const back = (path: string) => `/account/sign-in?next=${encodeURIComponent(path)}`

  it('the home page: only company people; an admin sees the quotes, a member that the account is ready', async () => {
    for (const who of ['anonymous', 'student', 'adviser', 'admin', 'admin without 2-step'] as Who[]) {
      expect((await ask(people[who], '/account/company')).redirect, who).toBe(back('/account/company'))
    }
    const admin = await htmlOf(a.admin, '/account/company')
    expect(admin).toContain('Company A')
    expect(admin).toContain('Quote requests')
    expect(admin).toContain(`/account/company/members?company=${a.company}`)
    expect(admin).not.toContain('Company B')
    const member = await htmlOf(a.member, '/account/company')
    expect(member).toContain('Your account is ready')
    expect(member).not.toContain('Quote requests')
    expect(member).not.toContain('/account/company/members')
    expect(await htmlOf(b.admin, '/account/company')).not.toContain('Company A')
  })

  it('the member list: only the admins of that company', async () => {
    const path = `/account/company/members?company=${a.company}`
    expect(await htmlOf(a.admin, path)).toContain(a.member.email)
    for (const who of ['member', 'other company admin'] as Who[]) expect((await ask(people[who], path)).status, who).toBe(404)
    for (const who of ['anonymous', 'student', 'sales'] as Who[]) expect((await ask(people[who], path)).redirect, who).toBe(back(path))
    for (const bad of ['', 'x', crypto.randomUUID(), `${a.company}&company=${b.company}`]) expect((await ask(a.admin, `/account/company/members?company=${bad}`)).status, bad).toBe(404)
  })

  it('a student sent to sign in from a company page is not sent back there (no loop)', async () => {
    for (const path of ['/account/company', `/account/company/members?company=${a.company}`]) {
      const first = (await ask(people.student, path)).redirect!
      expect(first).toBe(back(path))
      expect((await ask(people.student, first)).redirect, path).toBe('/account')
    }
  })

  it('the sign-in page sends a signed-in company person on to their pages', async () => {
    const signIn = (next: string) => `/account/sign-in?next=${encodeURIComponent(next)}`
    const list = `/account/company/members?company=${a.company}`
    for (const [from, to] of [
      ['/account/sign-in', '/account/company'],
      [signIn('/account'), '/account/company'],
      [signIn('/courses'), '/account/company'],
      [signIn('https://evil.example/account/company'), '/account/company'],
      [signIn('//evil.example'), '/account/company'],
      [signIn(list), list],
    ]) expect((await ask(a.member, from)).redirect, from).toBe(to)
    // Sent to a student page: they read why it is not for them.
    for (const next of ['/account/documents', '/account/applications/new?course=x']) expect(await htmlOf(a.member, signIn(next)), next).toContain('href="/account/company"')
    // Staff and visitors stay on it.
    for (const who of ['admin', 'sales', 'anonymous'] as Who[]) for (const next of ['/account', list]) expect((await ask(people[who], signIn(next))).status, who).toBe(200)
    expect(await htmlOf(people.student, '/account/sign-in').catch(() => '')).not.toContain('href="/account/company"')
  })

  it('the account page (password, data, delete): only company people', async () => {
    const path = '/account/company/settings'
    for (const who of ['anonymous', 'student', 'adviser', 'admin', 'admin without 2-step'] as Who[]) expect((await ask(people[who], path)).redirect, who).toBe(back(path))
    const html = await htmlOf(a.member, path)
    for (const words of [a.member.email, 'Change password', 'Download my data', 'Delete my account', 'Change email address']) expect(html).toContain(words)
    expect(await htmlOf(a.admin, '/account/company')).toContain('href="/account/company/settings"')
  })

  it('a company person on a student page goes to the company home, not to sign in', async () => {
    for (const path of ['/account', '/account/profile', '/account/saved']) expect((await ask(a.member, path)).redirect, path).toBe('/account/company')
  })

  it('every company page passes the accessibility check', async () => {
    const pending = await waitingInvite(payload, a.admin, a.company)
    const pages: [Browser, string][] = [
      [a.admin, '/account/company'],
      [a.member, '/account/company'],
      [a.admin, `/account/company/members?company=${a.company}`],
      [a.member, '/account/company/settings'],
      [new Browser(), `/account/company/accept?token=${linkFor(mail, pending.email)}`],
      [new Browser(), '/account/company/accept?token=nothing'],
    ]
    for (const [browser, path] of pages) expect(await a11yProblems(await htmlOf(browser, path)), path).toEqual([])
  })
})

it('a person in two companies sees each, with the right role in each', async () => {
  const c = await newCompany(payload, mail, people.sales, { companyName: 'Company C' })
  expect((await c.admin.send('POST', '/company-members/invite', { company: c.company, email: a.member.email, role: 'company_admin' })).status).toBe(200)
  await settle()
  const res = await new Browser().send('POST', '/company-members/accept', { token: linkFor(mail, a.member.email) })
  expect(res.body).toMatchObject({ signedIn: false })
  const html = await htmlOf(a.member as Person, '/account/company')
  expect(html).toContain('Company C')
  expect(html).toContain(`/account/company/members?company=${c.company}`)
  expect(html).not.toContain(`/account/company/members?company=${a.company}`)
})
