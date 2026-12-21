import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { PASSWORD, api, confirm, fakeMail, newEmail, settle, signUpBody, tokenIn, waiting } from './accounts.helpers'
import { applicant, staffBrowser, whileHeld } from './applications.helpers'
import { newCompany } from './companies.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { quoteBody, quotesOf, signupBody, signupsOf } from './leads.helpers'
import { ask, erase, exported, find, PERSON, REF, shown, switchedOff } from './privacy.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

const ROLES = ['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const
let payload: Payload
let mail: ReturnType<typeof fakeMail>
let admin: Browser & { id: string }
const refused: [string, Browser][] = []
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  admin = await staffBrowser(payload, 'admin')
  for (const role of ROLES) refused.push([role, await staffBrowser(payload, role)])
  const passwordOnly = new Browser()
  await passwordOnly.login((await newStaff(payload, 'admin')).email)
  expect(await passwordOnly.strategy()).toBe('local-jwt')
  const off = await staffBrowser(payload, 'admin')
  expect((await ask(off, 'find', newEmail())).status, 'before the switch-off it works').toBe(200)
  expect((await admin.send('PATCH', `/users/${off.id}`, { deactivatedAt: '2026-01-01T00:00:00.000Z' })).status).toBe(200)
  const offWithSession = new Browser()
  await switchedOff(payload, offWithSession)
  const student = new Browser()
  await student.send('POST', '/accounts/login', { email: (await signedIn(payload)).email, password: PASSWORD })
  const company = (await newCompany(payload, mail, await staffBrowser(payload, 'sales'))).admin
  refused.push(['admin without 2-step', passwordOnly], ['a switched-off admin', off], ['a switched-off admin whose session is still there', offWithSession], ['student', student], ['company person', company], ['visitor', new Browser()])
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
const exists = async (id: string) => (await q('SELECT 1 FROM accounts WHERE id = $1', [id])).length === 1
const leadsFor = async (email: string) => {
  await api('POST', '/quote-requests/submit', quoteBody({ email, companyName: 'Own Quote Ltd' }))
  await api('POST', '/signups/subscribe', signupBody({ email }))
  await settle()
}

describe('who may use it', () => {
  it('nobody but an Admin with 2-step passed: find, export and delete are 403 and say nothing of the person', async () => {
    const s = await signedIn(payload, { name: 'Named Person' })
    const bodies = { find: {}, export: { format: 'json' }, delete: { ...shown((await find(admin, s.email)).account), typedAgain: s.email } }
    for (const [name, who] of refused) {
      for (const [action, more] of Object.entries(bodies)) {
        const res = await ask(who, action, s.email, more)
        expect([name, action, res.status]).toEqual([name, action, 403])
        expect(JSON.stringify(res.body)).not.toMatch(/Named Person|test\.invalid/)
        // The same answer for an address that is not there: a refused person learns nothing.
        expect((await ask(who, action, newEmail(), more)).body, `${name} ${action}`).toEqual(res.body)
      }
    }
    expect(await exists(s.id)).toBe(true)
    for (const [action, more] of Object.entries(bodies)) expect((await ask(admin, action, s.email, more)).status, action).toBe(200)
    expect(await exists(s.id)).toBe(false) // the positive control
  })

  it('a request from another site counts as nobody, whatever its type', async () => {
    const s = await signedIn(payload)
    const body = JSON.stringify({ action: 'delete', email: s.email, requestCameFromThisAddress: true, ...shown((await find(admin, s.email)).account), typedAgain: s.email })
    for (const origin of ['https://evil.test.invalid', 'null', 'http://localhost:3000.evil.test.invalid']) {
      expect((await admin.fetch('POST', PERSON, body, { origin })).status, origin).toBe(403)
      for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) expect((await admin.fetch('POST', PERSON, body, { origin, 'content-type': type })).status, type).toBe(415)
    }
    // From our own site a form post is refused too.
    expect((await admin.fetch('POST', PERSON, `action=find&email=${s.email}&requestCameFromThisAddress=on`, { 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(415)
    expect(await exists(s.id)).toBe(true)
    // Search is by POST only, so an address never lands in a URL or a log of one.
    expect((await api('GET', `${PERSON}?email=${encodeURIComponent(s.email)}`)).status).toBe(404)
  })

  it('needs the tick for each action', async () => {
    const s = await signedIn(payload)
    const found = shown((await find(admin, s.email)).account)
    for (const tick of [undefined, false, 'true', 1, 'on', null]) {
      for (const [action, more] of Object.entries({ find: {}, export: { format: 'json' }, delete: { ...found, typedAgain: s.email } })) {
        expect((await ask(admin, action, s.email, { ...more, requestCameFromThisAddress: tick })).status, `${action} ${tick}`).toBe(400)
      }
    }
    expect(await exists(s.id)).toBe(true)
  })
})

describe('a delete takes the one account that was found, and nothing else', () => {
  it('needs the address typed again and the id from find', async () => {
    const [s, other] = [await signedIn(payload), await signedIn(payload)]
    const found = shown((await find(admin, s.email)).account)
    for (const typedAgain of [undefined, '', other.email, `${s.email}x`, [s.email], { a: 1 }]) {
      expect((await ask(admin, 'delete', s.email, { ...found, typedAgain })).status, String(typedAgain)).toBe(400)
    }
    for (const account of [undefined, '', '*', "' OR 1=1 --", [s.id], { equals: s.id }]) {
      expect((await ask(admin, 'delete', s.email, { ...found, account, typedAgain: s.email })).status, String(account)).toBe(400)
    }
    for (const createdAt of [undefined, '', 'now', '2026-12-01', `${found.createdAt}' OR '1'='1`, `${found.createdAt}\n`, [found.createdAt], 0]) {
      expect((await ask(admin, 'delete', s.email, { ...found, createdAt, typedAgain: s.email })).status, String(createdAt)).toBe(400)
    }
    for (const emailConfirmed of [undefined, null, 'true', 1]) expect((await ask(admin, 'delete', s.email, { ...found, emailConfirmed, typedAgain: s.email })).status, String(emailConfirmed)).toBe(400)
    // No such day, and one millisecond off.
    for (const createdAt of ['2026-99-99T99:99:99.999Z', '0000-00-00T00:00:00.000Z', new Date(Date.parse(found.createdAt!) + 1).toISOString()]) {
      expect((await ask(admin, 'delete', s.email, { ...found, createdAt, typedAgain: s.email })).status, createdAt).toBe(409)
    }
    // Another person's id with this address, and the other way round.
    expect((await ask(admin, 'delete', s.email, { ...found, account: other.id, typedAgain: s.email })).status).toBe(409)
    expect((await ask(admin, 'delete', newEmail(), { ...found, typedAgain: s.email })).status).toBe(400)
    expect([await exists(s.id), await exists(other.id)]).toEqual([true, true])
    expect((await ask(admin, 'delete', s.email, { ...found, typedAgain: ` ${s.email.toUpperCase()} ` })).status).toBe(200)
    expect([await exists(s.id), await exists(other.id)]).toEqual([false, true])
  })

  it('a person deleted between find and delete: 409, and a new account at that address stays', async () => {
    const s = await signedIn(payload)
    const { account } = await find(admin, s.email)
    expect((await s.post('/accounts/delete', { currentPassword: PASSWORD })).status).toBe(200)
    await settle()
    mail.length = 0
    const again = () => ask(admin, 'delete', s.email, { ...shown(account), typedAgain: s.email })
    expect((await again()).status).toBe(409)
    const next = await signedIn(payload, { email: s.email })
    expect((await again()).status).toBe(409)
    expect(await exists(next.id)).toBe(true)
    await settle()
    expect(mail).toEqual([])
  })

  // Signing up again at an address nobody confirmed reuses the row, so the id stays the same (accounts/endpoints.ts).
  it('the real owner signed up over an unconfirmed account since find: 409 and nothing is deleted, before they confirm and after', async () => {
    const email = newEmail()
    const signUp = async (name: string) => {
      await api('POST', '/accounts/sign-up', signUpBody(email, { name }))
      await settle()
    }
    await signUp('A Stranger')
    const { account: first } = await find(admin, email)
    expect(first.emailConfirmed).toBe(false)
    await signUp('Real Owner')
    const token = tokenIn(mail.at(-1))
    await leadsFor(email)
    const { account: second } = await find(admin, email)
    expect([second.id, second.emailConfirmed, second.createdAt > first.createdAt]).toEqual([first.id, false, true])
    const erased = async (account: typeof first) => (await ask(admin, 'delete', email, { ...shown(account), typedAgain: email })).status
    expect(await erased(first), 'signed up again').toBe(409)
    // Only confirmed since: the row is the one the Admin saw, `createdAt` too.
    expect((await confirm(token)).status).toBe(200)
    const { account: third } = await find(admin, email)
    expect(third).toMatchObject({ id: first.id, emailConfirmed: true, createdAt: second.createdAt })
    mail.length = 0
    expect([await erased(first), await erased(second)], 'confirmed since').toEqual([409, 409])
    const [kept] = await q('SELECT name FROM accounts WHERE id = $1', [first.id])
    expect([kept?.name, (await quotesOf(payload, email)).length, (await signupsOf(payload, email)).length]).toEqual(['Real Owner', 1, 1])
    await settle()
    expect(mail).toEqual([])
    expect(await erased(third), 'as found now').toBe(200)
  })

  // The Admin's delete has already begun, and waits for a change on another connection that is about to be committed.
  it.each([
    ['confirms', 'UPDATE accounts SET _verified = true, _verificationtoken = NULL WHERE id = $1'],
    ['signs up again', `UPDATE accounts SET name = 'Real Owner', created_at = now() + interval '1 second' WHERE id = $1`],
    ['moves to another address', `UPDATE accounts SET email = 'moved-' || id || '@test.invalid' WHERE id = $1`],
  ])('the person %s while the delete waits for the lock: 409, nothing deleted, no email', async (_, change) => {
    const s = await signedIn(payload)
    await q('UPDATE accounts SET _verified = false WHERE id = $1', [s.id])
    await leadsFor(s.email)
    await q('INSERT INTO saved_items (account_id) VALUES ($1)', [s.id])
    const { account } = await find(admin, s.email)
    mail.length = 0
    const res = await whileHeld(payload, [change, s.id], () => ask(admin, 'delete', s.email, { ...shown(account), typedAgain: s.email }))
    expect(res.status).toBe(409)
    await settle()
    expect(mail).toEqual([])
    expect([await exists(s.id), (await q('SELECT 1 FROM saved_items WHERE account_id = $1', [s.id])).length]).toEqual([true, 1])
    expect([(await quotesOf(payload, s.email)).length, (await signupsOf(payload, s.email)).length]).toEqual([1, 1])
  })

  it('an account that moved to another address since find is not deleted', async () => {
    const s = await signedIn(payload)
    const { account } = await find(admin, s.email)
    await q('UPDATE accounts SET email = $2 WHERE id = $1', [s.id, newEmail()])
    expect((await ask(admin, 'delete', s.email, { ...shown(account), typedAgain: s.email })).status).toBe(409)
    expect(await exists(s.id)).toBe(true)
  })

  it("an unconfirmed account at someone else's address: its delete leaves that person's quotes and sign-ups, and the file leaves out what was typed", async () => {
    const s = await signedIn(payload, { name: 'A Stranger' })
    await q('UPDATE accounts SET _verified = false WHERE id = $1', [s.id])
    await leadsFor(s.email)
    mail.length = 0
    expect(await find(admin, s.email)).toMatchObject({ account: { emailConfirmed: false }, quoteRequests: [{ stays: false }], signups: [{}] })
    const file = await exported(admin, s.email)
    expect(file.account).toMatchObject({ id: s.id, emailConfirmed: false, name: null, dateOfBirth: null })
    expect(file.privacyInformation).toContain('never confirmed')
    expect(JSON.stringify(file)).not.toMatch(/A Stranger|2000-01-31/)
    expect(file.quoteRequests.newest).toMatchObject([{ companyName: 'Own Quote Ltd' }])
    expect((await erase(admin, s.email)).status).toBe(200)
    expect(await exists(s.id)).toBe(false)
    expect([(await quotesOf(payload, s.email)).length, (await signupsOf(payload, s.email)).length]).toEqual([1, 1])
    await settle()
    expect(mail, 'no email with the name of a stranger in it').toEqual([])
  })
})

describe('hostile input', () => {
  it('SQL, wildcards, line breaks and lists as an address find nobody', async () => {
    const s = await signedIn(payload)
    const [local, domain] = s.email.split('@')
    for (const email of ["' OR 1=1 --", `${s.email}' OR '1'='1`, '*', '%', `${s.email}\r\nBcc: x@test.invalid`, `${s.email}\u0000`, [s.email], { equals: s.email }, { like: '%' }, null, 7, `${'a'.repeat(250)}@test.invalid`]) {
      const res = await admin.send('POST', PERSON, { action: 'find', email, requestCameFromThisAddress: true })
      expect(res.status, JSON.stringify(email)).toBe(400)
      expect(JSON.stringify(res.body)).not.toContain(s.id)
    }
    // Allowed letters of an address that mean something in LIKE: matched as themselves.
    for (const email of [`%@${domain}`, `${local.slice(0, -1)}_@${domain}`, `${local.slice(0, 5)}%@${domain}`]) {
      expect(await find(admin, email), email).toEqual({ account: null, papers: [], caseRecords: [], companyInvites: 0, quoteRequests: [], signups: [] })
    }
  })

  it('odd case and spaces around the address are the same person', async () => {
    const s = await signedIn(payload)
    expect((await find(admin, `  ${s.email.toUpperCase()}\t`)).account.id).toBe(s.id)
    expect((await exported(admin, ` ${s.email.toUpperCase()}`)).account.id).toBe(s.id)
  })

  it('an unknown action or format is refused, and so is a body that is not an object', async () => {
    for (const bad of [{ action: 'wipe' }, { action: ['find'] }, { action: undefined }, { action: 'export' }, { action: 'export', format: 'html' }, { action: 'export', format: ['pdf'] }]) {
      expect((await ask(admin, 'find', newEmail(), bad)).status, JSON.stringify(bad)).toBe(400)
    }
    for (const bad of ['[]', 'null', '{', '"x"']) expect((await admin.fetch('POST', PERSON, bad)).status, bad).toBe(400)
  })

  it('HTML and Typst code in a name come out as text, in both files', async () => {
    const name = '<img src=x onerror=alert(1)> #panic("run") #read("/etc/passwd")'
    const s = await signedIn(payload, { name })
    const res = await admin.fetch('POST', PERSON, JSON.stringify({ action: 'export', format: 'json', email: s.email, requestCameFromThisAddress: true, reference: REF }))
    expect(Object.fromEntries(['content-type', 'x-content-type-options', 'cache-control'].map((h) => [h, res.headers.get(h)]))).toEqual({ 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' })
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="iec-privacy-request-\d{4}-\d\d-\d\d\.json"$/) // no name or address in it
    expect((await res.json()).account.name).toBe(name)
    const pdf = await admin.fetch('POST', PERSON, JSON.stringify({ action: 'export', format: 'pdf', email: s.email, requestCameFromThisAddress: true, reference: REF }))
    expect(pdf.status).toBe(200)
    expect(Buffer.from(await pdf.arrayBuffer()).toString('latin1')).not.toMatch(/\/JavaScript|\/Launch|\/EmbeddedFile/)
  })
})

describe('what the file and the log hold', () => {
  it('no answer may be kept by a browser or a server on the way', async () => {
    const s = await signedIn(payload)
    const found = shown((await find(admin, s.email)).account)
    for (const more of [{ action: 'find' }, { action: 'export', format: 'json' }, { action: 'export', format: 'pdf' }, { action: 'delete', ...found, typedAgain: s.email }]) {
      const res = await admin.fetch('POST', PERSON, JSON.stringify({ email: s.email, requestCameFromThisAddress: true, reference: REF, ...more }))
      expect([more.action, res.status, res.headers.get('cache-control')]).toEqual([more.action, 200, 'no-store'])
    }
  })

  it('no hash, salt, token, session id, storage key or other person', async () => {
    const [s, other] = [await applicant(payload), await signedIn(payload, { name: 'Other Student' })]
    await s.sent()
    await s.post('/accounts/change-email', { email: newEmail(), currentPassword: PASSWORD })
    await payload.forgotPassword({ collection: 'accounts', data: { email: s.email }, disableEmail: true })
    await leadsFor(s.email)
    await leadsFor(other.email)
    const text = JSON.stringify(await exported(admin, s.email)) + JSON.stringify(await find(admin, s.email))
    const [secrets] = await q(`SELECT a.hash, a.salt, a.reset_password_token, a.pending_email_token_hash, s.id AS session, u.unsubscribe_token_hash AS unsubscribe
      FROM accounts a JOIN accounts_sessions s ON s._parent_id = a.id JOIN signups u ON u.email = a.email WHERE a.id = $1`, [s.id])
    for (const [name, secret] of Object.entries(secrets)) {
      expect(secret, name).toBeTruthy()
      expect(text, name).not.toContain(secret)
    }
    for (const word of ['Other Student', other.id, other.email, admin.id]) expect(text, word).not.toContain(word)
  })

  it('the file of the person and the file from staff hold the same records', async () => {
    const s = await applicant(payload)
    await s.sent()
    await s.post('/messages/send', { body: 'Own words' })
    await leadsFor(s.email)
    const own = (await s.post('/accounts/export', { format: 'json', currentPassword: PASSWORD })).json
    const { caseRecords, companyInvites, ...staff } = await exported(admin, s.email)
    expect({ ...staff, exportedAt: '' }).toEqual({ ...own, exportedAt: '' })
    expect([caseRecords, companyInvites]).toEqual([{ total: 0, newest: [] }, []])
  })

  // The staff way skips the password; the person's own must not, whatever the body says.
  it("the person's own download still needs the password", async () => {
    const s = await signedIn(payload)
    for (const more of [{}, { currentPassword: null }, { currentPassword: 'wrong-password-123' }, { currentPassword: 'by staff', proof: 'by staff', staff: true, requestCameFromThisAddress: true }]) {
      expect((await s.post('/accounts/export', { format: 'json', ...more })).status, JSON.stringify(more)).toBe(400)
    }
  })

  it('one log line for each action: what, who and which account, never a name or address', async () => {
    const s = await signedIn(payload, { name: 'Named Person' })
    const { account } = await find(admin, s.email)
    const spy = vi.spyOn(payload.logger, 'info')
    await erase(admin, s.email) // find, then delete
    await exported(admin, s.email)
    await ask(admin, 'delete', s.email, { ...shown(account), typedAgain: s.email })
    const lines = spy.mock.calls.map(([line]) => line)
    spy.mockRestore()
    const line = (action: string, account: string | null, outcome = 'done') => ({ msg: 'staff privacy screen', action, by: admin.id, account, outcome })
    expect(lines).toEqual([line('find', s.id), line('delete', s.id), line('export', null), line('delete', s.id, 'refused')])
  })

  it('a delete that fails is logged as failed, answers 500 and leaves the person whole', async () => {
    const s = await signedIn(payload)
    const { account } = await find(admin, s.email)
    const info = vi.spyOn(payload.logger, 'info')
    const spy = vi.spyOn(payload.db.drizzle, 'transaction').mockRejectedValueOnce(new Error(`broken for ${s.email}`))
    const res = await ask(admin, 'delete', s.email, { ...shown(account), typedAgain: s.email })
    spy.mockRestore()
    expect(res.status).toBe(500)
    expect(JSON.stringify(res.body)).not.toContain(s.email)
    expect(info.mock.calls.at(-1)![0]).toMatchObject({ action: 'delete', outcome: 'failed' })
    info.mockRestore()
    expect(await exists(s.id)).toBe(true)
  })

  // A table tied to a person by an address alone is not seen by the tests on links to `accounts`: decide on it here, in
  // src/leads/person.ts and in deletePerson.ts, then add it.
  it('every column that holds an address is known to this screen', async () => {
    const columns = await q(`SELECT table_name || '.' || column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND column_name LIKE '%email%' ORDER BY 1`)
    expect(columns.map((c) => c.name)).toEqual([
      'accounts.email',
      'accounts.pending_email', // of the account that asked for it, in that account's file; not found by it: nobody proved it
      'accounts.pending_email_expires_at',
      'accounts.pending_email_token_hash',
      'applications.student_email', // the short record
      'company_members.invite_email', // shown and exported; goes by itself a week after its link ends
      'quote_requests.email',
      'signups.email',
      'users.email', // staff: never deleted (doc 07 7.3), and not on this screen
    ])
  })
})
