import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { deletePerson } from '../src/accounts/deletePerson'
import { signedIn } from './accountItems.helpers'
import { PASSWORD, api, fakeMail, newEmail, settle, waiting } from './accounts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { canSeeCounts } from '../src/leads/rules'
import { q, quoteBody, quotesOf, signupBody, signupsOf } from './leads.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

type Role = 'admin' | 'adviser' | 'editor' | 'sales' | 'builder'
const ROLES: Role[] = ['admin', 'adviser', 'editor', 'sales', 'builder']
let payload: Payload
let mail: ReturnType<typeof fakeMail>
const staff = {} as Record<Role, Browser>
let passwordOnly: Browser // an Admin who has not passed 2-step
let student: Browser
let visitor: Browser

beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  for (const role of ROLES) {
    staff[role] = new Browser()
    await staff[role].enrol((await newStaff(payload, role)).email)
    expect(await staff[role].strategy(), role).toBe('totp')
  }
  passwordOnly = new Browser()
  await passwordOnly.login((await newStaff(payload, 'admin')).email)
  expect(await passwordOnly.strategy()).toBe('local-jwt')
  student = new Browser()
  const { email } = await signedIn(payload)
  await student.send('POST', '/accounts/login', { email, password: PASSWORD })
  visitor = new Browser()
})
afterAll(() => {
  vi.unstubAllEnvs()
  return payload.destroy()
})
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})

const everyone: [string, () => Browser][] = [
  ...ROLES.map((r): [string, () => Browser] => [r, () => staff[r]]),
  ['admin without 2-step', () => passwordOnly],
  ['student', () => student],
  ['visitor', () => visitor],
]
const newQuote = async (more: object = {}) => {
  const body = quoteBody(more)
  await api('POST', '/quote-requests/submit', body)
  return { body, id: (await quotesOf(payload, body.email))[0].id as string }
}
const newSignup = async (more: object = {}) => {
  const body = signupBody(more)
  await api('POST', '/signups/subscribe', body)
  await settle()
  return { body, id: (await signupsOf(payload, body.email))[0].id as string }
}

describe('the staff lists (T1-20)', () => {
  it('quote requests: Admin and Sales read them, nobody else, whatever the role or 2-step', async () => {
    const { body, id } = await newQuote()
    for (const [name, who] of everyone) {
      const reads = ['admin', 'sales'].includes(name)
      const list = await who().send('GET', '/quote-requests?limit=5')
      const one = await who().send('GET', `/quote-requests/${id}`)
      expect([name, list.status], name).toEqual([name, reads ? 200 : 403])
      expect([name, one.status], name).toEqual([name, reads ? 200 : 403])
      if (reads) expect(one.body.email).toBe(body.email)
      else expect(JSON.stringify([list.body, one.body])).not.toContain(body.email)
    }
  })

  it('quote requests can be filtered by status and pillar, by Sales', async () => {
    const { id } = await newQuote()
    const where = (field: string, value: string) => `/quote-requests?where[${field}][equals]=${value}&where[id][equals]=${id}`
    expect((await staff.sales.send('GET', where('pillar', '4'))).body.totalDocs).toBe(1)
    expect((await staff.sales.send('GET', where('pillar', '2'))).body.totalDocs).toBe(0)
    expect((await staff.sales.send('GET', where('status', 'new'))).body.totalDocs).toBe(1)
    expect((await staff.sales.send('GET', where('status', 'won'))).body.totalDocs).toBe(0)
  })

  it('sign-ups: Admin alone reads them, and never the secret hash, even by asking for it', async () => {
    const { body, id } = await newSignup()
    for (const [name, who] of everyone) {
      const list = await who().send('GET', `/signups?where[id][equals]=${id}`)
      const one = await who().send('GET', `/signups/${id}`)
      const admin = name === 'admin'
      expect([name, list.status, one.status]).toEqual([name, admin ? 200 : 403, admin ? 200 : 403])
      if (!admin) expect(JSON.stringify([list.body, one.body])).not.toContain(body.email)
    }
    const doc = (await staff.admin.send('GET', `/signups/${id}`)).body
    expect(Object.keys(doc).sort()).toEqual(['confirmedAt', 'createdAt', 'email', 'id', 'isAdult', 'marketingConsent', 'pillar', 'updatedAt'])
    const [row] = await signupsOf(payload, body.email)
    // Filtering on a field you may not read would let you guess it one letter at a time.
    for (const asked of ['unsubscribeTokenHash][exists]=true', `unsubscribeTokenHash][like]=${row.unsubscribe_token_hash.slice(0, 4)}`, 'unsubscribeTokenHash][equals]=x']) {
      const res = await staff.admin.send('GET', `/signups?where[${asked}`)
      expect(res.status, asked).toBeGreaterThanOrEqual(400)
      expect(JSON.stringify(res.body)).not.toContain(row.unsubscribe_token_hash)
    }
    const sorted = await staff.admin.send('GET', '/signups?sort=unsubscribeTokenHash&limit=3')
    expect(JSON.stringify(sorted.body)).not.toContain(row.unsubscribe_token_hash)
  })

  it('nobody creates or deletes either list through Payload, not even an Admin (G12)', async () => {
    const { id } = await newQuote()
    const sign = await newSignup()
    for (const [name, who] of everyone) {
      const b = who()
      expect((await b.send('POST', '/quote-requests', quoteBody({ pillar: '4', status: 'new' }))).status, `${name} create quote`).toBeGreaterThanOrEqual(400)
      expect((await b.send('POST', '/signups', { email: newEmail(), pillar: '5', isAdult: true, marketingConsent: false, unsubscribeTokenHash: 'x' })).status, `${name} create signup`).toBeGreaterThanOrEqual(400)
      expect((await b.send('DELETE', `/quote-requests/${id}`)).status, `${name} delete quote`).toBeGreaterThanOrEqual(400)
      expect((await b.send('DELETE', `/signups/${sign.id}`)).status, `${name} delete signup`).toBeGreaterThanOrEqual(400)
      expect((await b.send('DELETE', '/quote-requests?where[id][exists]=true')).status, `${name} bulk delete`).toBeGreaterThanOrEqual(400)
      expect((await b.send('PATCH', `/signups/${sign.id}`, { marketingConsent: true, confirmedAt: new Date().toISOString() })).status, `${name} patch signup`).toBeGreaterThanOrEqual(400)
    }
    expect(await q(payload, 'SELECT 1 FROM quote_requests WHERE id = $1', [id])).toHaveLength(1)
    expect((await q(payload, 'SELECT marketing_consent, confirmed_at FROM signups WHERE id = $1', [sign.id]))[0]).toEqual({ marketing_consent: false, confirmed_at: null })
    expect(await q(payload, `SELECT 1 FROM signups WHERE email = 'x'`)).toEqual([])
  })

  it('Admin and Sales change only the status of a quote; the date it was acted on follows by itself', async () => {
    const { body, id } = await newQuote()
    for (const role of ['adviser', 'editor', 'builder'] as const) {
      expect((await staff[role].send('PATCH', `/quote-requests/${id}`, { status: 'won' })).status, role).toBe(403)
    }
    expect((await visitor.send('PATCH', `/quote-requests/${id}`, { status: 'won' })).status).toBe(403)
    expect((await passwordOnly.send('PATCH', `/quote-requests/${id}`, { status: 'won' })).status).toBe(403)
    expect((await student.send('PATCH', `/quote-requests/${id}`, { status: 'won' })).status).toBe(403)
    expect((await quotesOf(payload, body.email))[0]).toMatchObject({ status: 'new', acted_on: null })

    const tamper = { status: 'contacted', companyName: 'Hacked', email: 'hacked@test.invalid', topic: 'x', message: 'x', teamSize: 999, pillar: '2', actedOn: '2000-01-01T00:00:00.000Z', createdAt: '2000-01-01T00:00:00.000Z' }
    expect((await staff.sales.send('PATCH', `/quote-requests/${id}`, tamper)).status).toBe(200)
    const [row] = await quotesOf(payload, body.email)
    expect(row).toMatchObject({ status: 'contacted', company_name: body.companyName, topic: body.topic, message: body.message, pillar: '4' })
    expect(Number(row.team_size)).toBe(20)
    expect(new Date(row.created_at).getFullYear()).toBeGreaterThan(2025)
    const first = new Date(row.acted_on)
    expect(first.getFullYear()).toBeGreaterThan(2025)

    await staff.admin.send('PATCH', `/quote-requests/${id}`, { status: 'won' })
    expect(new Date((await quotesOf(payload, body.email))[0].acted_on)).toEqual(first) // the first answer counts
    await staff.sales.send('PATCH', `/quote-requests/${id}`, { status: 'new' })
    expect((await quotesOf(payload, body.email))[0]).toMatchObject({ status: 'new', acted_on: null })
    expect((await staff.sales.send('PATCH', `/quote-requests/${id}`, { status: 'sold' })).status).toBeGreaterThanOrEqual(400)
  })

  it('has no version history', async () => {
    const { id } = await newQuote()
    for (const [name, who] of everyone) {
      expect((await who().send('GET', `/quote-requests/versions`)).status, name).toBeGreaterThanOrEqual(400)
      expect((await who().send('GET', `/quote-requests/${id}/versions`)).status, name).toBeGreaterThanOrEqual(400)
    }
  })

  // The app has no GraphQL route; these run Payload's own GraphQL handler to prove the rules hold if one were added.
  // The first check makes sure the names below are real: a misspelt field would also "fail" and prove nothing.
  describe('GraphQL, if a route were ever added', () => {
    const gql = (query: string, who: Browser) => who.graphql(query)
    const refused = (res: Awaited<ReturnType<Browser['graphql']>>) => {
      expect(res.errors?.length, JSON.stringify(res)).toBeGreaterThan(0)
      expect(JSON.stringify(res.errors)).not.toMatch(/Cannot query field|Unknown argument|Unknown type|Syntax Error|Expected type/) // a real refusal, not a typo
    }

    it('the names are real: Admin and Sales read through it, and the 2-step rule still applies', async () => {
      await newQuote()
      for (const who of [staff.admin, staff.sales]) {
        const res = await gql('{ QuoteRequests(limit: 5) { totalDocs docs { id email } } }', who)
        expect(res.errors, JSON.stringify(res)).toBeUndefined()
        expect((res.data as { QuoteRequests: { totalDocs: number } }).QuoteRequests.totalDocs).toBeGreaterThan(0)
      }
      const signups = await gql('{ Signups(limit: 5) { totalDocs } }', staff.admin)
      expect(signups.errors, JSON.stringify(signups)).toBeUndefined()
      const noSecondStep = await gql('{ QuoteRequests(limit: 5) { totalDocs } }', passwordOnly)
      expect(noSecondStep.data?.QuoteRequests ?? null).toBeNull()
    })

    it('reading: only Admin and Sales (quotes) and Admin (sign-ups), each with 2-step, see any row', async () => {
      await newQuote()
      await newSignup()
      for (const [name, who] of everyone) {
        const quotes = await gql('{ QuoteRequests(limit: 5) { docs { id email message } } }', who())
        const lists = await gql('{ Signups(limit: 5) { docs { id email unsubscribeTokenHash } } }', who())
        const docs = (res: typeof quotes, key: string) => ((res.data as Record<string, { docs: unknown[] }> | null)?.[key]?.docs ?? []).length
        expect([name, docs(quotes, 'QuoteRequests') > 0], name).toEqual([name, ['admin', 'sales'].includes(name)])
        expect([name, docs(lists, 'Signups') > 0], name).toEqual([name, name === 'admin'])
        expect(JSON.stringify(lists)).not.toContain('unsubscribeTokenHash":"') // the hidden secret never comes back
      }
    })

    it('no one creates or deletes a lead through it, and no one changes a sign-up', async () => {
      const { id } = await newQuote()
      const signup = await newSignup()
      const before = (await q(payload, `SELECT (SELECT count(*)::int FROM quote_requests) AS a, (SELECT count(*)::int FROM signups) AS b`))[0]
      for (const [, who] of everyone) {
        refused(await gql('mutation { createQuoteRequest(data: { companyName: "x", contactName: "y", email: "gq@test.invalid", topic: "Other" }) { id } }', who()))
        refused(await gql(`mutation { deleteQuoteRequest(id: "${id}") { id } }`, who()))
        refused(await gql('mutation { createSignup(data: { email: "gq@test.invalid", pillar: "5", isAdult: true }) { id } }', who()))
        refused(await gql(`mutation { deleteSignup(id: "${signup.id}") { id } }`, who()))
        refused(await gql(`mutation { updateSignup(id: "${signup.id}", data: { marketingConsent: true }) { id } }`, who()))
      }
      expect((await q(payload, `SELECT (SELECT count(*)::int FROM quote_requests) AS a, (SELECT count(*)::int FROM signups) AS b`))[0]).toEqual(before)
      expect(await signupsOf(payload, signup.body.email)).toHaveLength(1)
      expect(await quotesOf(payload, 'gq@test.invalid')).toEqual([])
    })
  })
})

describe('the counts screen (T1-21)', () => {
  it('Admin, Adviser, Editor and Sales see numbers; others and anyone without 2-step are refused', async () => {
    for (const [name, who] of everyone) {
      const res = await who().send('GET', '/leads/counts')
      const sees = ['admin', 'adviser', 'editor', 'sales'].includes(name)
      expect([name, res.status]).toEqual([name, sees ? 200 : 403])
      expect([name, 'clicksByKind' in (res.body ?? {})]).toEqual([name, sees]) // the click numbers go to the same people and nobody else
    }
  })

  it('counts quotes by status and sign-ups by list, with no name and no money', async () => {
    const read = async () => (await staff.editor.send('GET', '/leads/counts')).body
    const before = await read()
    const { id } = await newQuote({ companyName: 'Counted Ltd' })
    await staff.sales.send('PATCH', `/quote-requests/${id}`, { status: 'lost' })
    const { body } = await newSignup({ pillar: '3' })
    const after = await read()
    expect(after.quotesByStatus.lost - before.quotesByStatus.lost).toBe(1)
    expect(after.quotesByStatus.new - before.quotesByStatus.new).toBe(0)
    expect(after.signupsByPillar['3'].total - before.signupsByPillar['3'].total).toBe(1)
    expect(after.signupsByPillar['3'].confirmed - before.signupsByPillar['3'].confirmed).toBe(0)
    expect(Object.keys(after.signupsByPillar)).toEqual(expect.arrayContaining(['2', '3', '5']))
    expect(JSON.stringify(after)).not.toMatch(/Counted|test\.invalid|@|price|eur|€/i)
    expect(JSON.stringify(after)).not.toContain(body.email)
  })
})

describe('the privacy tool for someone with no account (T1-22)', () => {
  const ask = (who: Browser, email: string, action: string, more: object = {}) =>
    who.send('POST', '/leads/privacy', { email, action, requestCameFromThisAddress: true, ...more })
  const person = async () => {
    const email = newEmail()
    await api('POST', '/quote-requests/submit', quoteBody({ email, companyName: 'Erase Me Ltd' }))
    await api('POST', '/signups/subscribe', signupBody({ email, pillar: '2' }))
    await api('POST', '/signups/subscribe', signupBody({ email, pillar: '5' }))
    await settle()
    return email
  }

  it('only an Admin who passed 2-step may use it, whatever they ask', async () => {
    const email = await person()
    for (const [name, who] of everyone) {
      for (const action of ['find', 'export', 'delete']) {
        const res = await ask(who(), email, action)
        expect([name, action, res.status], `${name} ${action}`).toEqual([name, action, name === 'admin' ? 200 : 403])
        if (name !== 'admin') expect(JSON.stringify(res.body)).not.toContain('Erase Me')
        if (name === 'admin' && action === 'export') break // the next one would delete it
      }
    }
    expect(await quotesOf(payload, email)).toHaveLength(1) // nobody but the Admin got to `delete`
  })

  it('shows and deletes nothing unless the Admin ticks that the request came from that address', async () => {
    const email = await person()
    for (const tick of [false, undefined, 'true', 1, null, 'on']) {
      for (const action of ['find', 'export', 'delete']) {
        const res = await staff.admin.send('POST', '/leads/privacy', { email, action, requestCameFromThisAddress: tick })
        expect([action, String(tick), res.status]).toEqual([action, String(tick), 400])
        expect(JSON.stringify(res.body)).not.toContain('Erase Me')
      }
    }
    expect(await quotesOf(payload, email)).toHaveLength(1)
    expect(await signupsOf(payload, email)).toHaveLength(2)
  })

  it('refuses a wrong body in the same way for everyone', async () => {
    for (const [name, who] of everyone) {
      expect((await who().send('POST', '/leads/privacy', { email: 'nope', action: 'find', requestCameFromThisAddress: true })).status, name).toBe(name === 'admin' ? 400 : 403)
    }
    for (const bad of [{ action: 'wipe' }, { action: ['find'] }, { email: ['a@test.invalid'], action: 'find' }, { email: 'a@test.invalid\r\nBcc: x@test.invalid', action: 'find' }, {}]) {
      expect((await staff.admin.send('POST', '/leads/privacy', { requestCameFromThisAddress: true, ...bad })).status, JSON.stringify(bad)).toBe(400)
    }
  })

  it('finds by address in any letter case, shows no names, exports everything, deletes only that address', async () => {
    const email = await person()
    const bystander = await person()
    const found = await ask(staff.admin, email.toUpperCase(), 'find')
    expect(found.body.quoteRequests).toHaveLength(1)
    expect(found.body.signups.map((s: { pillar: string }) => s.pillar).sort()).toEqual(['2', '5'])
    expect(JSON.stringify(found.body)).not.toMatch(/Erase Me|Sam Example|test\.invalid/)

    const out = await ask(staff.admin, email, 'export')
    expect(out.body.quoteRequests[0]).toMatchObject({ companyName: 'Erase Me Ltd', email, status: 'new', pillar: '4' })
    expect(out.body.signups).toHaveLength(2)
    expect(JSON.stringify(out.body)).not.toMatch(/unsubscribe|token|hash/i)

    const spy = vi.spyOn(payload.logger, 'info')
    const gone = await ask(staff.admin, email, 'delete')
    expect(gone.body).toEqual({ deleted: { quoteRequests: 1, signups: 2 } })
    expect(JSON.stringify(spy.mock.calls)).not.toContain(email)
    spy.mockRestore()
    expect([await quotesOf(payload, email), await signupsOf(payload, email)]).toEqual([[], []])
    expect(await quotesOf(payload, bystander)).toHaveLength(1)
    expect(await signupsOf(payload, bystander)).toHaveLength(2)
    expect((await ask(staff.admin, email, 'delete')).body).toEqual({ deleted: { quoteRequests: 0, signups: 0 } })
  })

  it('is one transaction: a failure part way deletes nothing', async () => {
    const email = await person()
    const real = payload.db.drizzle.transaction.bind(payload.db.drizzle) as (run: (tx: Tx) => Promise<unknown>) => Promise<unknown>
    type Tx = { execute: (...a: unknown[]) => Promise<unknown> }
    // The second delete fails: the first one must be undone with it.
    const spy = vi.spyOn(payload.db.drizzle, 'transaction').mockImplementation(((run: (tx: Tx) => Promise<unknown>) =>
      real(async (tx) => {
        const execute = tx.execute.bind(tx)
        let n = 0
        tx.execute = async (...args: unknown[]) => {
          if (++n === 2) throw new Error('second delete failed')
          return execute(...args)
        }
        return run(tx)
      })) as never)
    let res
    try {
      res = await ask(staff.admin, email, 'delete')
    } finally {
      spy.mockRestore()
    }
    expect(res.status).toBe(500)
    expect(await quotesOf(payload, email)).toHaveLength(1)
  })
})

describe('deleting or exporting a student account (doc 07 7.2 step 7)', () => {
  const leadsFor = async (email: string) => {
    await api('POST', '/quote-requests/submit', quoteBody({ email, message: 'Needs a quote' }))
    await api('POST', '/signups/subscribe', signupBody({ email, pillar: '3', marketingConsent: true }))
    await settle()
  }

  it('a confirmed student takes their own quotes and sign-ups with them, and nobody else\'s', async () => {
    const s = await signedIn(payload)
    const other = newEmail()
    await leadsFor(s.email)
    await leadsFor(other)
    const res = await s.post('/accounts/delete', { currentPassword: PASSWORD })
    expect(res.status).toBe(200)
    expect([await quotesOf(payload, s.email), await signupsOf(payload, s.email)]).toEqual([[], []])
    expect(await quotesOf(payload, other)).toHaveLength(1)
    expect(await signupsOf(payload, other)).toHaveLength(1)
  })

  it('an account whose email was never confirmed deletes none of them', async () => {
    const s = await signedIn(payload)
    await q(payload, 'UPDATE accounts SET _verified = false WHERE id = $1', [s.id])
    await leadsFor(s.email)
    expect(await deletePerson(payload, s.id)).toBe(true)
    expect(await quotesOf(payload, s.email)).toHaveLength(1)
    expect(await signupsOf(payload, s.email)).toHaveLength(1)
  })

  it('a company account leaves its quotes and sign-ups alone (D-153)', async () => {
    const s = await signedIn(payload, { kind: 'company' })
    await leadsFor(s.email)
    expect(await deletePerson(payload, s.id)).toBe(true)
    expect(await quotesOf(payload, s.email)).toHaveLength(1)
    expect(await signupsOf(payload, s.email)).toHaveLength(1)
  })

  it('the data download holds the same rows, and not other people\'s, and no secret', async () => {
    const s = await signedIn(payload)
    const other = newEmail()
    await leadsFor(s.email)
    await leadsFor(other)
    const { json, text } = await s.post('/accounts/export', { format: 'json', currentPassword: PASSWORD })
    expect(json.quoteRequests.total).toBe(1)
    expect(json.quoteRequests.newest).toHaveLength(1)
    expect(json.quoteRequests.newest[0]).toMatchObject({ email: s.email, message: 'Needs a quote', status: 'new', pillar: '4' })
    expect(json.signups).toMatchObject([{ email: s.email, pillar: '3', marketingConsent: true, isAdult: true }])
    expect(text).not.toContain(other)
    const [row] = await signupsOf(payload, s.email)
    expect(text).not.toContain(row.unsubscribe_token_hash)
    const pdf = await s.post('/accounts/export', { format: 'pdf', currentPassword: PASSWORD })
    expect([pdf.status, pdf.bytes.subarray(0, 4).toString()]).toEqual([200, '%PDF'])
  })

  // Company people download their own data since M10 (before, 403); the quotes with their address stay with the company.
  it('a company account gets no leads in a download either, even with its own address on some', async () => {
    const company = await signedIn(payload, { kind: 'company' })
    await leadsFor(company.email)
    const { status, json } = await company.post('/accounts/export', { format: 'json', currentPassword: PASSWORD })
    expect(status).toBe(200)
    expect([json.quoteRequests, json.signups]).toEqual([{ total: 0, newest: [] }, []])
  })
})

describe('what the lead tables hold about a person', () => {
  // Same idea as the account tables in security.export.test.ts: a new column is a new fact about a person, so decide on it
  // in src/leads/data.ts (export and privacy tool), then add it here.
  it('every column is exported by the privacy tool, or withheld on purpose', async () => {
    const columns = async (table: string) =>
      (await q(payload, `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [table])).map((c) => c.name).sort()
    expect(await columns('quote_requests')).toEqual(
      // updated_at: never shown. company_id and company_note (M10): the quote then belongs to the company record, whose
      // people see the note on their company page; a company person's own export is the staff screen (M11).
      ['acted_on', 'company_id', 'company_name', 'company_note', 'contact_name', 'created_at', 'email', 'id', 'message', 'pillar', 'status', 'team_size', 'topic', 'topic_other', 'updated_at'].sort(),
    )
    expect(await columns('signups')).toEqual(
      ['confirmed_at', 'created_at', 'email', 'id', 'is_adult', 'marketing_consent', 'pillar', 'unsubscribe_token_hash', 'updated_at'].sort(), // the hash is a secret, updated_at never shown
    )
    const { body } = await newQuote()
    const out = (await staff.admin.send('POST', '/leads/privacy', { email: body.email, action: 'export', requestCameFromThisAddress: true })).body
    expect(Object.keys(out.quoteRequests[0]).sort()).toEqual(['actedOn', 'companyName', 'contactName', 'createdAt', 'email', 'id', 'message', 'pillar', 'status', 'teamSize', 'topic', 'topicOther'])
    const sign = await newSignup()
    const signOut = (await staff.admin.send('POST', '/leads/privacy', { email: sign.body.email, action: 'export', requestCameFromThisAddress: true })).body
    expect(Object.keys(signOut.signups[0]).sort()).toEqual(['confirmedAt', 'createdAt', 'email', 'id', 'isAdult', 'marketingConsent', 'pillar'])
  })

  it('no table points at an account by id (they are tied to a person by email alone), so delete and export must stay hand-made', async () => {
    const links = await q(payload, `SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('quote_requests', 'signups') AND column_name LIKE '%account%'`)
    expect(links).toEqual([])
  })
})

describe('the counts view in the admin panel', () => {
  const user = (role: string, more: object = {}) => ({ collection: 'users', id: crypto.randomUUID(), role, _strategy: 'totp', ...more })

  it('is for the four roles with 2-step passed, and for nobody else', () => {
    for (const role of ['admin', 'adviser', 'editor', 'sales']) expect(canSeeCounts(user(role)), role).toBe(true)
    for (const [name, who] of [
      ['builder', user('builder')],
      ['teacher', user('teacher')],
      ['admin without 2-step', user('admin', { _strategy: 'local-jwt' })],
      ['switched-off admin', user('admin', { deactivatedAt: '2026-01-01T00:00:00.000Z' })],
      ['student', { collection: 'accounts', id: crypto.randomUUID(), kind: 'student', _strategy: 'local-jwt' }],
      ['student claiming a role', { collection: 'accounts', role: 'admin', _strategy: 'totp' }],
      ['nobody', null],
    ] as const) {
      expect(canSeeCounts(who), name).toBe(false)
    }
  })
})
