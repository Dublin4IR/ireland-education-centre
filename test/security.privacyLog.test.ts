import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { PASSWORD, api, fakeMail, newEmail, settle, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { quoteBody, quotesOf, signupBody, signupsOf } from './leads.helpers'
import { ask, find, PERSON, shown } from './privacy.helpers'
import { privacyLogOf } from '../src/leads/data'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

// The record of who exported or deleted whose data on the staff privacy screen, through both endpoints.
let payload: Payload
let mail: ReturnType<typeof fakeMail>
let admin: Awaited<ReturnType<typeof staffBrowser>>
const others: [string, Browser][] = []
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  admin = await staffBrowser(payload, 'admin')
  for (const role of ['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const) others.push([role, await staffBrowser(payload, role)])
  const passwordOnly = new Browser()
  await passwordOnly.login((await newStaff(payload, 'admin')).email)
  for (const kind of ['student', 'company'] as const) {
    const person = new Browser()
    await person.send('POST', '/accounts/login', { email: (await signedIn(payload, { kind })).email, password: PASSWORD })
    others.push([kind, person])
  }
  others.push(['admin without 2-step', passwordOnly], ['visitor', new Browser()])
})
afterAll(() => {
  vi.unstubAllEnvs()
  return payload.destroy()
})
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const newest = async () => Number((await q('SELECT coalesce(max(id), 0) AS id FROM privacy_log'))[0].id)
const since = (id: number) => q('SELECT user_id, action, format, account_id, counts, reference FROM privacy_log WHERE id > $1 ORDER BY id', [id])
const leadsFor = async (email: string) => {
  await api('POST', '/quote-requests/submit', quoteBody({ email }))
  await api('POST', '/signups/subscribe', signupBody({ email }))
  await settle()
}
const held = async (email: string) => [(await q('SELECT 1 FROM accounts WHERE email = $1', [email])).length, (await quotesOf(payload, email)).length, (await signupsOf(payload, email)).length]
const deleteLeads = (who: Browser, email: string, more: object = {}) => who.send('POST', '/leads/privacy', { action: 'delete', email, requestCameFromThisAddress: true, reference: 'REQ-014', ...more })
// Every action that is recorded, for one person with an account, quotes and sign-ups.
const everyAction = async (email: string) => {
  const found = shown((await find(admin, email)).account)
  return {
    json: (who: Browser, more: object = {}) => ask(who, 'export', email, { format: 'json', ...more }),
    pdf: (who: Browser, more: object = {}) => ask(who, 'export', email, { format: 'pdf', ...more }),
    leads: (who: Browser, more: object = {}) => deleteLeads(who, email, more),
    account: (who: Browser, more: object = {}) => ask(who, 'delete', email, { ...found, typedAgain: email, ...more }),
  }
}
// While `run` runs, nothing can be written to the record.
const withNoLog = async (run: () => Promise<void>) => {
  await q('ALTER TABLE privacy_log RENAME TO privacy_log_gone')
  try {
    await run()
  } finally {
    await q('ALTER TABLE privacy_log_gone RENAME TO privacy_log')
  }
}

describe('what is recorded', () => {
  it('each export and delete, with the Admin of the session, the reference and the account; a search is not', async () => {
    const s = await signedIn(payload, { name: 'Named Person' })
    await leadsFor(s.email)
    const from = await newest()
    const act = await everyAction(s.email)
    // Whoever the body names, the row says who was signed in.
    const forged = { user_id: s.id, userId: s.id, by: s.id, user: s.id, at: '2020-01-01', account_id: s.id }
    for (const [name, reference] of [['json', ' REQ-014\n'], ['pdf', '2026/12_a'], ['leads', 'REQ-014'], ['account', 'REQ-014']] as const) {
      expect((await act[name](admin, { reference, ...forged })).status, name).toBe(200)
    }
    const row = { user_id: admin.id, account_id: s.id, format: null, counts: null, reference: 'REQ-014' }
    expect(await since(from)).toEqual([
      { ...row, action: 'export', format: 'json' },
      { ...row, action: 'export', format: 'pdf', reference: '2026/12_a' },
      { ...row, action: 'delete', counts: { quoteRequests: 1, signups: 1 } },
      { ...row, action: 'delete' },
    ])
    expect(await held(s.email)).toEqual([0, 0, 0])
    // Nothing in the whole record leads back to the person.
    const text = JSON.stringify(await q('SELECT * FROM privacy_log'))
    expect(text).not.toMatch(/@|test\.invalid|Named|Person/i)
    expect(text).not.toContain(s.email.split('@')[0])
    expect((await q(`SELECT max(at) > now() - interval '1 minute' AS now FROM privacy_log`))[0].now).toBe(true)
  })

  it('someone with no account: no account id, through both endpoints', async () => {
    const email = newEmail()
    await leadsFor(email)
    const from = await newest()
    expect((await ask(admin, 'export', email, { format: 'json', account: admin.id })).status).toBe(200)
    expect((await deleteLeads(admin, email, { account: admin.id })).status).toBe(200)
    expect(await since(from)).toMatchObject([
      { action: 'export', account_id: null, counts: null },
      { action: 'delete', account_id: null, counts: { quoteRequests: 1, signups: 1 } },
    ])
  })

  it('the list has the newest 50, newest first, with the name of the Admin', async () => {
    await q(`INSERT INTO privacy_log (user_id, action, reference) SELECT $1, 'delete', 'LIST-' || g FROM generate_series(1, 60) g`, [admin.id])
    const rows = await privacyLogOf(payload.db.drizzle)
    expect(rows).toHaveLength(50)
    expect([rows[0], rows[49]]).toMatchObject([{ reference: 'LIST-60', by: 'admin', action: 'delete' }, { reference: 'LIST-11' }])
  })
})

describe('the reference', () => {
  it('missing, an address, a name with a space, too long or hostile: 400 through both endpoints, and nothing is exported, deleted or recorded', async () => {
    const s = await signedIn(payload)
    await leadsFor(s.email)
    const from = await newest()
    const act = await everyAction(s.email)
    const bad = [undefined, null, '', '   ', s.email, 'a1@b.ie', 'Mary Murphy', 'Mary Murphy 1', 'MaryMurphy', 'R1', `R${'1'.repeat(30)}`, "R1'; DROP TABLE privacy_log; --", '<b>REQ-1</b>', 'REQ-1\nREQ-2', 'REQ-1\u0000', 'REQ-\uff11\uff12', 'R\u00c9Q-14', 'REQ.14', '=1+1', 14, 100, ['REQ-014'], { a: 1 }, true]
    for (const reference of bad) {
      for (const [name, run] of Object.entries(act)) {
        const res = await run(admin, { reference })
        expect([name, res.status], JSON.stringify(reference)).toEqual([name, 400])
        expect(res.body.errors[0].data.errors.map((e: { path: string }) => e.path)).toEqual(['reference'])
        if (typeof reference === 'string' && reference.trim().length > 3) expect(JSON.stringify(res.body)).not.toContain(reference)
      }
    }
    expect([await held(s.email), await since(from)]).toEqual([[1, 1, 1], []])
  })

  it('the table itself refuses one that is not a reference', async () => {
    for (const reference of ['a1@test.invalid', 'Mary Murphy 1', 'Murphy', 'R1', null]) {
      await expect(q(`INSERT INTO privacy_log (user_id, action, reference) VALUES ($1, 'delete', $2)`, [admin.id, reference]), String(reference)).rejects.toThrow(/privacy_log/)
    }
  })

  it('one typed for a search is neither kept nor logged', async () => {
    const from = await newest()
    const spy = vi.spyOn(payload.logger, 'info')
    expect((await admin.send('POST', PERSON, { action: 'find', email: newEmail(), requestCameFromThisAddress: true, reference: 'someone@test.invalid' })).status).toBe(200)
    expect(JSON.stringify(spy.mock.calls)).not.toContain('@')
    spy.mockRestore()
    expect(await since(from)).toEqual([])
  })
})

describe('never one without the other', () => {
  it('when the record cannot be written, no file is sent and nothing is deleted, through both endpoints', async () => {
    const s = await signedIn(payload, { name: 'Named Person' })
    await leadsFor(s.email)
    await q('INSERT INTO saved_items (account_id) VALUES ($1)', [s.id])
    const act = await everyAction(s.email)
    mail.length = 0
    await withNoLog(async () => {
      for (const [name, run] of Object.entries(act)) {
        const res = await run(admin)
        expect([name, res.status]).toEqual([name, 500])
        expect(JSON.stringify(res.body)).not.toMatch(/Named Person|test\.invalid|quoteRequests/)
      }
    })
    await settle()
    expect(mail).toEqual([])
    expect([await held(s.email), (await q('SELECT 1 FROM saved_items WHERE account_id = $1', [s.id])).length]).toEqual([[1, 1, 1], 1])
    expect((await act.account(admin)).status).toBe(200) // the positive control
  })

  it('a delete that fails at the last moment leaves no row, through both endpoints', async () => {
    const s = await signedIn(payload)
    await leadsFor(s.email)
    const from = await newest()
    const act = await everyAction(s.email)
    const { drizzle } = payload.db
    const real = drizzle.transaction.bind(drizzle)
    for (const name of ['leads', 'account'] as const) {
      let written = 0
      const spy = vi.spyOn(drizzle, 'transaction').mockImplementationOnce(((work: (tx: unknown) => Promise<unknown>) =>
        real(async (tx) => {
          await work(tx)
          written = (await tx.execute(`SELECT 1 FROM privacy_log WHERE id > ${from}`)).rows.length
          throw new Error('late')
        })) as never)
      expect((await act[name](admin)).status, name).toBe(500)
      spy.mockRestore()
      expect(written, `${name}: the row was there, in the same transaction`).toBe(1)
    }
    expect([await held(s.email), await since(from)]).toEqual([[1, 1, 1], []])
  })

  it('an account that changed since the search (409) and a file that cannot be made (500) leave no row', async () => {
    const s = await signedIn(payload)
    const act = await everyAction(s.email)
    await q('UPDATE accounts SET _verified = false WHERE id = $1', [s.id])
    const from = await newest()
    expect((await act.account(admin)).status).toBe(409)
    // Letters that crash Typst (test/security.export.test.ts).
    await q('UPDATE accounts SET _verified = true, country = $2 WHERE id = $1', [s.id, '\u2067\u2012\u0740\u202a'])
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const lines = vi.spyOn(payload.logger, 'info')
    expect((await act.pdf(admin)).status).toBe(500)
    log.mockRestore()
    expect(lines.mock.calls.map(([line]) => line), 'the server log says it failed').toContainEqual({ msg: 'staff privacy screen', action: 'export', by: admin.id, account: s.id, outcome: 'failed' })
    lines.mockRestore()
    expect(await since(from)).toEqual([])
  })
})

it('no answer of either endpoint may be kept by a browser or a server on the way, errors too', async () => {
  const s = await signedIn(payload)
  await leadsFor(s.email)
  const good = { email: s.email, requestCameFromThisAddress: true, reference: 'REQ-014' }
  const gone = { account: crypto.randomUUID(), emailConfirmed: true, createdAt: '2026-01-01T00:00:00.000Z', typedAgain: s.email }
  const type = { 'content-type': 'text/plain' }
  const visitor = new Browser()
  const calls: [number, Browser, string, object | string, Record<string, string>?][] = [
    ...['/leads/privacy', PERSON].flatMap((path): typeof calls => [
      [200, admin, path, { ...good, action: 'find' }],
      [400, admin, path, { ...good, action: 'wipe' }],
      [400, admin, path, '{'],
      [403, visitor, path, { ...good, action: 'find' }],
      [415, admin, path, { ...good, action: 'find' }, type],
    ]),
    [409, admin, PERSON, { ...good, ...gone, action: 'delete' }],
    [200, admin, '/leads/privacy', { ...good, action: 'delete' }],
  ]
  const check = async (list: typeof calls) => {
    for (const [status, who, path, body, headers] of list) {
      const res = await who.fetch('POST', path, typeof body === 'string' ? body : JSON.stringify(body), headers)
      expect([path, res.status, res.headers.get('cache-control')], JSON.stringify(body)).toEqual([path, status, 'no-store'])
    }
  }
  await check(calls)
  await withNoLog(() => check([[500, admin, '/leads/privacy', { ...good, action: 'delete' }], [500, admin, PERSON, { ...good, action: 'export', format: 'json' }]]))
})

describe('who may read and write it', () => {
  it('nobody but an Admin with 2-step can cause a row', async () => {
    const s = await signedIn(payload)
    await leadsFor(s.email)
    const from = await newest()
    const act = await everyAction(s.email)
    for (const [who, browser] of others) {
      for (const [name, run] of Object.entries(act)) {
        const res = await run(browser)
        expect([who, name, res.status]).toEqual([who, name, 403])
        expect(JSON.stringify(res.body)).not.toContain('REQ-')
      }
    }
    expect([await held(s.email), await since(from)]).toEqual([[1, 1, 1], []])
  })

  // The screen that lists it is tried as every role in test/security.leadsViews.test.ts.
  it('no address of the app reads, writes, changes or deletes a row, for any role, Admin too', async () => {
    await q(`INSERT INTO privacy_log (user_id, action, reference) VALUES ($1, 'delete', 'STAYS-1')`, [admin.id])
    const all = () => q('SELECT * FROM privacy_log ORDER BY id')
    const before = await all()
    const id = await newest()
    for (const [who, browser] of [['admin', admin] as [string, Browser], ...others]) {
      for (const slug of ['privacy_log', 'privacy-log', 'privacyLog']) {
        for (const [method, path] of [['GET', ''], ['POST', ''], ['PATCH', `/${id}`], ['DELETE', `/${id}`]]) {
          const res = await browser.send(method, `/${slug}${path}`, method === 'GET' ? undefined : { reference: 'FORGED-1', user_id: admin.id, action: 'delete' })
          expect([who, method, slug, res.status]).toEqual([who, method, slug, 404])
        }
      }
    }
    expect(Object.keys(payload.collections).filter((slug) => /privacy/i.test(slug))).toEqual([]) // so no GraphQL type either
    expect(await all()).toEqual(before)
  })

  it('row level security is on, and the Data API roles may do nothing', async () => {
    expect(await q(`SELECT relrowsecurity FROM pg_class WHERE oid = 'privacy_log'::regclass`)).toEqual([{ relrowsecurity: true }])
    for (const role of ['anon', 'authenticated']) {
      expect(await q(`SELECT has_table_privilege($1, 'privacy_log', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') AS any, has_sequence_privilege($1, 'privacy_log_id_seq', 'USAGE, SELECT, UPDATE') AS seq`, [role]), role).toEqual([{ any: false, seq: false }])
    }
    // No link that would delete a row, or stop a person from being deleted.
    expect(await q(`SELECT conname FROM pg_constraint WHERE contype = 'f' AND 'privacy_log'::regclass IN (conrelid, confrelid)`)).toEqual([])
  })
})
