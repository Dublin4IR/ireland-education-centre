import { createLocalReq, type Payload } from 'payload'
import type { ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { exportPdf } from '../src/accounts/exportPdf'
import { MAX_CASES, exportForStaff } from '../src/leads/person'
import { exportPerson, MAX_MESSAGE_BYTES, MAX_QUOTES, MAX_SIGN_INS } from '../src/accounts/exportPerson'
import { newAccount } from './accounts.helpers'
import { ANSWERS } from './applications.helpers'
import { publish } from './facts.helpers'
import { payloadInstance } from './helpers'

const started = vi.hoisted(() => [] as ChildProcess[])
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>()
  const execFile = (...args: [string, string[], object, () => void]) => {
    const child = real.execFile(...args)
    started.push(child)
    return child
  }
  return { ...real, execFile }
})
// The most memory the PDF process has held so far, from Linux (as in CI and on Vercel).
const peak = () => {
  try {
    return Number(readFileSync(`/proc/${started.at(-1)?.pid}/status`, 'utf8').match(/VmHWM:\s+(\d+)/)?.[1] ?? 0) / 1000
  } catch {
    return 0 // not started yet, or ended
  }
}

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows

// An account someone attacks for months (its sign-in log has no limit), that also saved 2,000 courses, wrote 1,000
// messages of the greatest length, and sent 10 applications (3 can be
// open at once) with the longest answers and 10 steps each with the longest notes. Anyone can send a quote request in
// this address's name, so 300 of them with the longest message (2,000 letters of 3 bytes) are sent, and 3 sign-ups.
it('50,000 sign-in tries, 2,000 saved courses, 1,000 long messages, 10 full applications with 100 files and 300 long quote requests stay under 3 seconds, 300 MB in the server, 300 MB in the PDF process and the 4.5 MB answer limit', async () => {
  const { id } = await newAccount(payload)
  const course = await publish(payload, 'courses')
  const mark = `perf-export-${id}`
  try {
    const [{ hash }] = await q('SELECT hash FROM accounts WHERE id = $1', [id])
    await q(`INSERT INTO signin_log (account_id, success, at) SELECT $1, false, now() - g * interval '1 minute' FROM generate_series(1, 50000) g`, [id])
    // Every column but the generated search column, which the database fills in and refuses to take as a value.
    const [{ columns }] = await q(`SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) AS columns FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'courses' AND is_generated = 'NEVER'`)
    await q(`INSERT INTO courses (${columns}) SELECT ${columns.split(', ').map((c: string) => `r.${c}`).join(', ')}
      FROM courses c, generate_series(1, 2000) g, LATERAL jsonb_populate_record(c, jsonb_build_object('id', gen_random_uuid(), 'slug', $2 || '-' || g)) r WHERE c.id = $1`, [course.id, mark])
    await q(`INSERT INTO saved_items (account_id, course_id) SELECT $1, id FROM courses WHERE slug LIKE $2 || '-%'`, [id, mark])
    await q(`INSERT INTO messages (student_id, sender_account_id, body) SELECT $1, $1, repeat('A "word"' || chr(10), 500) FROM generate_series(1, 1000)`, [id])
    const answers = { ...ANSWERS, ...Object.fromEntries(['workExperience', 'studyGaps', 'note'].map((key) => [key, 'A "word" '.repeat(222)])) }
    await q(`WITH a AS (INSERT INTO applications (student_id, status, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, answers, submitted_at, closed_at, outcome)
        SELECT $1, 'refused', 'Test', $2, 'Partner', 'MSc Data', 'Dublin', 9, 2028, $3, now(), now(), 'refused' FROM generate_series(1, 10) RETURNING id)
      INSERT INTO application_events (application_id, from_status, to_status, note) SELECT a.id, 'offer', 'refused', repeat('A "word" ', 55) FROM a, generate_series(1, 10)`, [id, mark, JSON.stringify(answers)])
    // Ten files on each application (the most), each with the longest name (200 letters of 3 bytes).
    await q(`INSERT INTO student_documents (application_id, student_id, doc_type, scan_status, filename, prefix, _objectkey, mime_type, filesize, original_name, uploaded_by_account_id)
      SELECT a.id, $1, 'transcript_or_certificate', 'clean', gen_random_uuid() || '.pdf', 'docs', gen_random_uuid(), 'application/pdf', 1000, repeat('€', 200), $1
      FROM applications a, generate_series(1, 10) WHERE a.student_id = $1`, [id])
    const [{ email }] = await q('SELECT email FROM accounts WHERE id = $1', [id])
    await q(`INSERT INTO quote_requests (company_name, contact_name, email, team_size, topic, message, created_at)
      SELECT 'Perf Ltd', 'Perf Person', lower($1), 20, 'Other', repeat('€', 2000), now() - g * interval '1 minute' FROM generate_series(1, 300) g`, [email])
    await q(`INSERT INTO signups (email, pillar, is_adult, unsubscribe_token_hash) SELECT lower($1), p::enum_signups_pillar, true, $2 || p FROM unnest(ARRAY['2','3','5']) p`, [email, mark])
    const req = await createLocalReq({ user: { id, collection: 'accounts' } as never }, payload)
    const memory = process.memoryUsage.rss()
    const start = performance.now()
    const data = (await exportPerson(req, { id } as never, hash))!
    let pdfMemory = 0
    const watch = setInterval(() => (pdfMemory = Math.max(pdfMemory, peak())), 5)
    const pdf = await exportPdf(data).finally(() => clearInterval(watch))
    const ms = performance.now() - start
    const json = Buffer.byteLength(JSON.stringify(data, null, 2))
    const grown = (process.memoryUsage.rss() - memory) / 1e6
    const measured = JSON.stringify({ ms, json, pdf: pdf.length, grown, pdfMemory })
    expect(data.signIns.newest).toHaveLength(MAX_SIGN_INS)
    expect(data.signIns.total).toBe(50_000)
    expect(data.savedItems).toHaveLength(2000)
    expect(data.applications.map((a) => a.history.length)).toEqual(Array(10).fill(10))
    expect(data.messages.total).toBe(1000)
    expect(data.quoteRequests.total).toBe(300)
    expect(data.quoteRequests.newest).toHaveLength(MAX_QUOTES)
    expect(data.signups).toHaveLength(3)
    expect(data.documents).toHaveLength(100)
    // What the applications take is left out of the messages. The stored rows are written a little shorter than the exported ones.
    const leads = JSON.stringify({ quoteRequests: data.quoteRequests.newest, signups: data.signups, documents: data.documents })
    const fit = Math.floor((MAX_MESSAGE_BYTES - Buffer.byteLength(JSON.stringify(data.applications)) - Buffer.byteLength(leads)) / 4500)
    expect(Math.abs(data.messages.newest.length - fit), `${data.messages.newest.length} of ${fit}`).toBeLessThanOrEqual(2)
    expect(data.savedItems[0].title, 'read as the student').toBeTruthy()
    expect(json, measured).toBeLessThan(2_500_000)
    expect(pdf.length, measured).toBeLessThan(2_500_000)
    expect(ms, measured).toBeLessThan(3000)
    expect(grown, measured).toBeLessThan(300)
    expect(pdfMemory, measured).toBeLessThan(300)
    expect(pdfMemory, 'it was measured').toBeGreaterThan(50)

    // The staff file of the same person (T1-22), who also left 150 short records with long names behind from an account
    // deleted before. The same limits: its PDF has more in it than the person's own.
    await q(`WITH a AS (INSERT INTO applications (status, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, submitted_at, closed_at, outcome)
        SELECT 'withdrawn', repeat('n', 100), lower($1), repeat('p', 200), repeat('c', 200), 'Dublin', 9, 2028, now(), now(), 'withdrawn' FROM generate_series(1, 150) RETURNING id)
      INSERT INTO application_events (application_id, from_status, to_status) SELECT a.id, 'offer', 'withdrawn' FROM a, generate_series(1, 10)`, [email])
    const from = performance.now()
    const staff = await exportForStaff(payload, email)
    const staffPdf = await exportPdf(staff)
    const staffMs = performance.now() - from
    const staffJson = Buffer.byteLength(JSON.stringify(staff, null, 2))
    const staffMeasured = JSON.stringify({ staffMs, staffJson, staffPdf: staffPdf.length })
    expect(staff.caseRecords.total).toBe(150)
    expect(staff.caseRecords.newest).toHaveLength(MAX_CASES)
    expect(staff.savedItems[0].title, 'read as the student').toBeTruthy()
    expect(staffPdf.length, staffMeasured).toBeLessThan(2_500_000)
    expect(staffJson, staffMeasured).toBeLessThan(3_000_000) // the person's own limit and room for the records; Vercel refuses 4.5 MB
    expect(staffMs, staffMeasured).toBeLessThan(3000)
  } finally {
    await q('DELETE FROM signin_log WHERE account_id = $1', [id])
    await q('DELETE FROM student_documents WHERE student_id = $1', [id])
    await q('DELETE FROM application_events WHERE application_id IN (SELECT id FROM applications WHERE student_id = $1)', [id])
    await q('DELETE FROM applications WHERE student_id = $1', [id])
    await q('DELETE FROM application_events WHERE application_id IN (SELECT id FROM applications WHERE student_name = $1)', ['n'.repeat(100)])
    await q('DELETE FROM applications WHERE student_name = $1', ['n'.repeat(100)])
    await q('DELETE FROM messages WHERE student_id = $1', [id])
    await q('DELETE FROM saved_items WHERE account_id = $1', [id])
    await q('DELETE FROM quote_requests WHERE company_name = $1 AND contact_name = $2', ['Perf Ltd', 'Perf Person'])
    await q('DELETE FROM signups WHERE unsubscribe_token_hash LIKE $1 || $2', [mark, '%'])
    await q(`DELETE FROM courses WHERE slug LIKE $1 || '-%'`, [mark])
  }
})

// Someone whose account is gone, or who never had one: strangers sent 1,000 quote requests with the longest text in this
// address's name, and 150 short records are left, each with ten steps and one proof with the longest name.
it('the staff file for an address with no account stays under the same size limits and 3 seconds', async () => {
  const email = `perf-alone-${crypto.randomUUID()}@test.invalid`
  try {
    await q(`INSERT INTO quote_requests (company_name, contact_name, email, team_size, topic, topic_other, message, created_at)
      SELECT repeat('€', 200), repeat('€', 100), $1, 100000, 'Other', repeat('€', 200), repeat('€', 2000), now() - g * interval '1 minute' FROM generate_series(1, 1000) g`, [email])
    await q(`WITH a AS (INSERT INTO applications (status, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, submitted_at, closed_at, outcome)
        SELECT 'withdrawn', repeat('n', 100), $1, repeat('p', 200), repeat('c', 200), 'Dublin', 9, 2028, now(), now(), 'withdrawn' FROM generate_series(1, 150) RETURNING id),
      e AS (INSERT INTO application_events (application_id, from_status, to_status) SELECT a.id, 'offer', 'withdrawn' FROM a, generate_series(1, 10))
      INSERT INTO student_documents (application_id, doc_type, scan_status, filename, prefix, _objectkey, mime_type, filesize, original_name)
      SELECT a.id, 'enrolment_proof', 'clean', gen_random_uuid() || '.pdf', 'docs', gen_random_uuid(), 'application/pdf', 1000, repeat('€', 200) FROM a`, [email])
    const from = performance.now()
    const data = await exportForStaff(payload, email)
    const pdf = await exportPdf(data)
    const ms = performance.now() - from
    const json = Buffer.byteLength(JSON.stringify(data, null, 2))
    const measured = JSON.stringify({ ms, json, pdf: pdf.length })
    expect(data.account).toBeNull()
    expect([data.quoteRequests.total, data.quoteRequests.newest.length]).toEqual([1000, MAX_QUOTES])
    expect([data.caseRecords.total, data.caseRecords.newest.length, data.documents.length]).toEqual([150, MAX_CASES, 150])
    expect(json, measured).toBeLessThan(2_500_000)
    expect(pdf.length, measured).toBeLessThan(2_500_000)
    expect(ms, measured).toBeLessThan(3000)
  } finally {
    await q('DELETE FROM quote_requests WHERE email = $1', [email])
    await q('DELETE FROM student_documents WHERE application_id IN (SELECT id FROM applications WHERE student_email = $1)', [email])
    await q('DELETE FROM application_events WHERE application_id IN (SELECT id FROM applications WHERE student_email = $1)', [email])
    await q('DELETE FROM applications WHERE student_email = $1', [email])
  }
})
