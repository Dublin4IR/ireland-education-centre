import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { PASSWORD, api, newEmail, waiting } from './accounts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const ask = { format: 'json', currentPassword: PASSWORD }

describe('download my data', () => {
  it('needs the password, a known format, and a signed-in student, whatever else the body says', async () => {
    const [s, victim, company] = [await signedIn(payload), await signedIn(payload), await signedIn(payload, { kind: 'company' })]
    for (const currentPassword of ['wrong-password-123', '', undefined, { a: 1 }]) {
      expect((await s.post('/accounts/export', { ...ask, currentPassword })).status).toBe(400)
    }
    for (const format of ['html', '', undefined, ['pdf'], '../pdf']) expect((await s.post('/accounts/export', { ...ask, format })).status).toBe(400)
    expect((await api('POST', '/accounts/export', ask)).status).toBe(401)
    expect((await company.post('/accounts/export', ask)).status).toBe(403)
    const { json } = await s.post('/accounts/export', { ...ask, id: victim.id, account: victim.id, email: victim.email })
    expect(json.account.id).toBe(s.id)
  })

  it('refuses staff, even an Admin past 2-step', async () => {
    const admin = new Browser()
    const { email } = await newStaff(payload, 'admin')
    await admin.enrol(email)
    expect(await admin.strategy()).toBe('totp')
    expect((await admin.send('POST', '/accounts/export', ask)).status).toBe(401)
  })

  it('stops after 10 tries an hour for one account, from any address', async () => {
    const s = await signedIn(payload)
    for (let i = 0; i < 10; i++) expect((await s.post('/accounts/export', ask)).status).toBe(200)
    expect((await s.post('/accounts/export', ask)).status).toBe(429)
  })

  it('an old password gets nothing when a reset lands right after the check', async () => {
    const s = await signedIn(payload)
    const token = await payload.forgotPassword({ collection: 'accounts', data: { email: s.email }, disableEmail: true })
    const real = payload.login
    const spy = vi.spyOn(payload, 'login').mockImplementation((async (args: Parameters<typeof real>[0]) => {
      try {
        return await real.call(payload, args)
      } finally {
        await api('POST', '/accounts/reset-password', { token, password: 'another-fake-password-2' })
      }
    }) as typeof real)
    expect((await s.post('/accounts/export', ask)).status).toBe(409)
    spy.mockRestore()
  })

  it('holds no secret: not the hash, salt, tokens or session ids', async () => {
    const s = await signedIn(payload)
    await s.post('/accounts/change-email', { email: newEmail(), currentPassword: PASSWORD })
    await payload.forgotPassword({ collection: 'accounts', data: { email: s.email }, disableEmail: true })
    const { text } = await s.post('/accounts/export', ask)
    const [row] = await q(`SELECT a.hash, a.salt, a.reset_password_token, a.pending_email_token_hash, s.id AS session
      FROM accounts a JOIN accounts_sessions s ON s._parent_id = a.id WHERE a.id = $1`, [s.id])
    for (const [name, secret] of Object.entries(row)) {
      expect(secret, name).toBeTruthy()
      expect(text, name).not.toContain(secret)
    }
  })

  it('prints hostile text in the PDF as text: nothing is run or read', async () => {
    const name = '#panic("run") #read("/etc/passwd") $x$ ]]] \\ "}'
    const s = await signedIn(payload, { name, country: '‮\u0007#{', phone: 'x'.repeat(40) })
    const { status, bytes } = await s.post('/accounts/export', { ...ask, format: 'pdf' })
    expect(status).toBe(200) // #panic would stop it, and so would #read
    expect(bytes.toString('latin1')).not.toMatch(/\/JavaScript|\/Launch|\/EmbeddedFile/)
  })

  // Each of these aborts Typst 0.7.0 itself. If an upgrade makes one pass, find another: the process around it is what counts.
  it.each([['\u2067\u2012\u0740\u202a'], ['\u07bb\u0ac4\u200d'], ['\u07bb\t\u0ac4\u05d7']])('letters that crash Typst (%j) cost one answer, not the server', async (country) => {
    const s = await signedIn(payload, { country })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { status, json } = await s.post('/accounts/export', { ...ask, format: 'pdf' })
    const logged = JSON.stringify(log.mock.calls)
    log.mockRestore()
    expect(status).toBe(500)
    expect(json.errors[0].message).toContain('JSON')
    expect(logged).toMatch(/PDF process failed \(code (null|134), signal \w+\)/)
    expect(logged, 'personal data in the log').not.toContain(country.slice(0, 2))
    expect((await s.post('/accounts/export', ask)).json.account.country).toBe(country)
  })

  // The same list as in security.deleteAccount.test.ts, and one level deeper: M8 and M9 add to both.
  it('every column about a person is exported, or withheld on purpose', async () => {
    const columns = (await q(`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'accounts'`)).map((c) => c.name)
    const WITHHELD = ['_verificationtoken', 'hash', 'lock_until', 'login_attempts', 'pending_email_token_hash', 'reset_password_expiration', 'reset_password_token', 'salt']
    const s = await signedIn(payload)
    const spy = vi.spyOn(payload.db.drizzle, 'execute')
    const { json } = await s.post('/accounts/export', ask)
    const results = await Promise.all(spy.mock.results.map((r) => r.value as Promise<{ rows: Record<string, unknown>[] }>))
    spy.mockRestore()
    const read = Object.keys(results.flatMap((r) => r.rows).find((r) => 'sign_ins_total' in r)!).filter((c) => !c.startsWith('sign_ins') && c !== 'sessions')
    expect([...read, ...WITHHELD].sort()).toEqual(columns.sort())
    expect(Object.keys(json.account)).toHaveLength(read.length) // each one read is also handed over

    // The lists: a new column here is a new fact about a person, so decide on it in exportPerson.ts and then add it.
    const lists = await q(`SELECT table_name || '.' || column_name AS name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ('accounts_sessions', 'saved_items', 'signin_log')`)
    expect(lists.map((c) => c.name).sort()).toEqual([
      ...['_order', '_parent_id', 'created_at', 'expires_at', 'id'].map((c) => `accounts_sessions.${c}`), // id withheld: it is the sign-in itself
      ...['account_id', 'course_id', 'created_at', 'id', 'scholarship_id', 'updated_at'].map((c) => `saved_items.${c}`), // updated_at: never changed
      ...['account_id', 'at', 'id', 'success', 'user_id'].map((c) => `signin_log.${c}`), // user_id: staff
    ])

    const links = await q(`
      SELECT DISTINCT c.conrelid::regclass::text AS name FROM pg_constraint c WHERE c.contype = 'f' AND c.confrelid = 'accounts'::regclass
      UNION SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name LIKE '%account_id%' ORDER BY 1`)
    expect(links.map((l) => l.name)).toEqual([
      'accounts_sessions',
      'application_events',
      'applications',
      'payload_locked_documents_rels', // staff only, never about a student
      'payload_preferences_rels', // staff only
      'saved_items',
      'signin_log',
    ])
  })
})
