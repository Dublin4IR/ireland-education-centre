import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { PASSWORD, api, newEmail, waiting } from './accounts.helpers'
import { ANSWERS, applicant } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { newSlot } from './portal.helpers'
import { during, watchHash } from './signIn.helpers'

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
  // Company people too since M10 (GDPR access); before that they got 403.
  it('needs the password, a known format, and a signed-in person, whatever else the body says', async () => {
    const [s, victim, company] = [await signedIn(payload), await signedIn(payload), await signedIn(payload, { kind: 'company' })]
    for (const currentPassword of ['wrong-password-123', '', undefined, { a: 1 }]) {
      expect((await s.post('/accounts/export', { ...ask, currentPassword })).status).toBe(400)
    }
    for (const format of ['html', '', undefined, ['pdf'], '../pdf']) expect((await s.post('/accounts/export', { ...ask, format })).status).toBe(400)
    expect((await api('POST', '/accounts/export', ask)).status).toBe(401)
    expect((await company.post('/accounts/export', { ...ask, currentPassword: 'wrong-password-123' })).status).toBe(400)
    expect((await company.post('/accounts/export', { ...ask, id: victim.id })).json.account.id).toBe(company.id)
    const { json } = await s.post('/accounts/export', { ...ask, id: victim.id, account: victim.id, email: victim.email })
    expect(json.account.id).toBe(s.id)
  })

  it('refuses staff, even an Admin past 2-step', async () => {
    const admin = new Browser()
    const { email } = await newStaff(payload, 'admin')
    await admin.enrol(email)
    expect(await admin.strategy()).toBe('totp')
    expect((await admin.send('POST', '/accounts/export', ask)).status).toBe(401)
    expect((await admin.send('POST', '/accounts/delete', { currentPassword: PASSWORD })).status).toBe(401) // and deleting, now open to company people
    expect((await admin.send('GET', '/users/me')).body.user.email).toBe(email)
  })

  it('stops after 10 tries an hour for one account, from any address', async () => {
    const s = await signedIn(payload)
    for (let i = 0; i < 10; i++) expect((await s.post('/accounts/export', ask)).status).toBe(200)
    expect((await s.post('/accounts/export', ask)).status).toBe(429)
  })

  it('an old password gets nothing when a reset lands during the check', async () => {
    const s = await signedIn(payload)
    const token = await payload.forgotPassword({ collection: 'accounts', data: { email: s.email }, disableEmail: true })
    const [{ salt }] = await q('SELECT salt FROM accounts WHERE id = $1', [s.id])
    const race = during(salt, () => api('POST', '/accounts/reset-password', { token, password: 'another-fake-password-2' }))
    expect([400, 409]).toContain((await s.post('/accounts/export', ask)).status)
    watchHash(undefined)
    expect(race.ran, 'the race did not happen').toBe(true)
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
    const s = await signedIn(payload, { name, country: '‮\u0007#{' })
    await payload.db.pool.query(`UPDATE accounts SET phone = repeat('x', 40) WHERE id = $1`, [s.id]) // as before there was a rule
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

  it('of other people it holds the name of who answered or advised, and nothing else', async () => {
    const [s, other, adviser] = [await signedIn(payload), await signedIn(payload, { name: 'Other Student' }), await newStaff(payload, 'adviser')]
    await newSlot(payload, adviser.id, `now() - interval '5 days'`, s.id)
    await newSlot(payload, adviser.id, `now() - interval '4 days'`, other.id)
    await q(`INSERT INTO messages (student_id, sender_user_id, body) VALUES ($1, $3, 'to me'), ($2, $3, 'TO-THE-OTHER')`, [s.id, other.id, adviser.id])
    const helper = await newStaff(payload, 'adviser')
    await q('UPDATE users SET name = $2 WHERE id = $1', [helper.id, 'WHO-BOOKED-IT'])
    await newSlot(payload, adviser.id, `now() - interval '6 days'`, s.id)
    await q(`UPDATE consultation_slots SET booked_by_staff_id = $2 WHERE booked_by_id = $1 AND starts_at < now() - interval '5 days 12 hours'`, [s.id, helper.id])
    const { json, text } = await s.post('/accounts/export', ask)
    expect(json.consultations).toMatchObject([{ lengthMinutes: 30, adviserName: 'adviser', bookedByStaff: false, withdrawnAt: null }, { bookedByStaff: true }])
    expect(json.messages).toMatchObject({ total: 1, newest: [{ from: 'iec', senderName: 'adviser', text: 'to me', readAt: null }] })
    for (const secret of ['WHO-BOOKED-IT', helper.id, helper.email, adviser.email, adviser.id, other.id, other.email, 'Other Student', 'TO-THE-OTHER', 'meet.google.com']) expect(text, secret).not.toContain(secret)
  })

  it('an application, a consultation and a message of the same student are all in both files', async () => {
    const s = await applicant(payload)
    const adviser = await newStaff(payload, 'adviser')
    const id = await s.sent()
    await newSlot(payload, adviser.id, undefined, s.id)
    await s.post('/messages/send', { body: 'Own words' })
    const { json } = await s.post('/accounts/export', ask)
    expect(Object.keys(json).slice(2)).toEqual(['account', 'savedItems', 'consultations', 'applications', 'messages', 'companies', 'documents', 'quoteRequests', 'signups', 'sessions', 'signIns'])
    expect(json).toMatchObject({ applications: [{ id, answers: ANSWERS, history: [{}, {}] }], consultations: [{ adviserName: 'adviser' }], messages: { total: 1, newest: [{ text: 'Own words' }] } })
    expect((await s.post('/accounts/export', { ...ask, format: 'pdf' })).status).toBe(200)
  })

  it('a very long application leaves less room for messages, and the newest one is always there', async () => {
    const s = await applicant(payload)
    const id = await s.start()
    for (const body of ['€'.repeat(5000), '₹'.repeat(5000)]) expect((await s.post('/messages/send', { body })).status).toBe(200)
    expect((await s.post('/accounts/export', ask)).json.messages.newest).toHaveLength(2)
    await q(`INSERT INTO application_events (application_id, from_status, to_status, note) SELECT $1, 'offer', 'offer', repeat('€', 500) FROM generate_series(1, 700)`, [id])
    const { json } = await s.post('/accounts/export', ask)
    expect(json.messages).toMatchObject({ total: 2, newest: [{ text: '₹'.repeat(5000) }] })
  })

  // The same list as in security.deleteAccount.test.ts, and one level deeper: M8 adds to both.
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
      WHERE table_schema = 'public' AND table_name IN ('accounts_sessions', 'company_members', 'consultation_slots', 'messages', 'saved_items', 'signin_log', 'student_documents', 'document_access_log', 'privacy_log')`)
    expect(lists.map((c) => c.name).sort()).toEqual([
      ...['_order', '_parent_id', 'created_at', 'expires_at', 'id'].map((c) => `accounts_sessions.${c}`), // id withheld: it is the sign-in itself
      // Withheld: ids, and meet_link, which other students of the same block use too. Exported: the adviser's name, the times, and that staff booked it, not who.
      // Exported: the company's name, the role and since when. Withheld: ids, the invite columns (empty once joined; the hash is a secret).
      ...['account_id', 'company_id', 'created_at', 'id', 'invite_email', 'invite_expires_at', 'invite_failed_at', 'invite_token_hash', 'member_role', 'updated_at'].map((c) => `company_members.${c}`),
      ...['adviser_id', 'booked_at', 'booked_by_id', 'booked_by_staff_id', 'cancelled_at', 'created_at', 'id', 'length_minutes', 'meet_link', 'starts_at', 'updated_at'].map((c) => `consultation_slots.${c}`),
      // Withheld for now: who at IEC opened which file and when. The Admin reads it on its own screen (D-132).
      ...['action', 'actor_account_id', 'actor_user_id', 'at', 'document_id', 'id', 'student_id'].map((c) => `document_access_log.${c}`),
      ...['body', 'created_at', 'id', 'read_at', 'sender_account_id', 'sender_user_id', 'student_id', 'updated_at'].map((c) => `messages.${c}`), // ids withheld; sender as a name
      // Withheld: which Admin exported or deleted what for a request, and when. IEC's own record of its work, read on the staff privacy screen.
      ...['account_id', 'action', 'at', 'counts', 'format', 'id', 'reference', 'user_id'].map((c) => `privacy_log.${c}`),
      ...['account_id', 'course_id', 'created_at', 'id', 'scholarship_id', 'updated_at'].map((c) => `saved_items.${c}`), // updated_at: never changed
      ...['account_id', 'at', 'id', 'success', 'user_id'].map((c) => `signin_log.${c}`), // user_id: staff
      // The list of files, never the files (owner, 18 Dec 2026). Exported: original_name, doc_type, scan_status, application_id,
      // created_at, and uploaded_by_user_id as "IEC". Withheld: ids, the storage key (prefix, _objectkey, filename, url) and
      // what Payload fills for every upload (size, type, image sizes).
      ...['_objectkey', 'application_id', 'created_at', 'doc_type', 'filename', 'filesize', 'height', 'id', 'mime_type', 'original_name', 'prefix', 'scan_status', 'scanned_at',
        'student_id', 'thumbnail_u_r_l', 'updated_at', 'uploaded_by_account_id', 'uploaded_by_user_id', 'url', 'width'].map((c) => `student_documents.${c}`),
    ])

    const links = await q(`
      SELECT DISTINCT c.conrelid::regclass::text AS name FROM pg_constraint c WHERE c.contype = 'f' AND c.confrelid = 'accounts'::regclass
      UNION SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name LIKE '%account_id%' ORDER BY 1`)
    expect(links.map((l) => l.name)).toEqual([
      'accounts_sessions',
      'application_events',
      'applications',
      'companies', // main_contact_account_id: blanked by the database (SN); the company stays (doc 07 7.1)
      'company_members',
      'consultation_slots',
      'document_access_log', // above
      'messages',
      'payload_locked_documents_rels', // staff only, never about a student
      'payload_preferences_rels', // staff only
      'privacy_log', // above
      'saved_items',
      'signin_log',
      'student_documents', // above
    ])
  })
})
