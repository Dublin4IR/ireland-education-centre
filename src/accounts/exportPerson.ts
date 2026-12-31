import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import type { PayloadRequest } from 'payload'
import type { Answers } from '../applications/answers'
import type { Account, SavedItem } from '../payload-types'
import type { Db } from '../consultations/slots'
import { leadsOf } from '../leads/data'
import { siteUrl } from '../siteUrl'

// Everything held about a person, for themselves (doc 07 7.2, T1-33; GDPR Articles 15 and 20). Grows with deletePerson:
// test/security.export.test.ts fails on a new table or a new accounts column until it is added here or named as withheld.

// Sign-in tries are not limited (src/signInLog.ts) and Vercel refuses an answer over 4.5 MB, so only the newest are listed.
export const MAX_SIGN_INS = 10_000
// Same reason: the newest messages, up to this many bytes of text, less what the applications take. Line breaks and quotes
// take two bytes each in JSON.
export const MAX_MESSAGE_BYTES = 900_000
// Quote requests with this address are bounded the same way: anyone can send one in a stranger's name, so there is no
// natural limit. The newest, up to this many; each holds up to 2,000 letters of 3 bytes. They take from the room of the messages.
export const MAX_QUOTES = 100
const ONE_MESSAGE = 15_000 // 5,000 letters of 3 bytes, the most one can take, so the newest is always there

type Row = Record<string, string | boolean | null> & {
  sessions: { created_at: string | null; expires_at: string }[]
  sign_ins: { at: string; success: boolean }[]
  sign_ins_total: number
}
type ApplicationRow = Record<'id' | 'student_name' | 'student_email' | 'partner_name' | 'course_title' | 'campus_name' | 'status' | 'created_at' | 'updated_at', string> &
  Record<'submitted_at' | 'closed_at' | 'outcome' | 'papers_deleted_at', string | null> & {
    intake_month: string
    intake_year: string
    answers: Answers | null
    history: { at: string; from: string; to: string; by_student: boolean; note: string | null }[]
  }
// The words for a status, as the student sees them; the key itself if it has none.
const label = (column: string) => sql`coalesce((SELECT label FROM site_settings_application_statuses WHERE key = ${sql.raw(column)} LIMIT 1), ${sql.raw(column)})`
const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null)

// Applications and papers are read here for the person's own file and, by another condition, for the short case records
// that stay after an account is deleted (src/leads/person.ts).
export const applicationRows = async (db: Db, where: SQL, newest?: number) =>
  (await db.execute<ApplicationRow>(sql`
    SELECT id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, ${label('status')} AS status, answers,
      submitted_at, closed_at, outcome, papers_deleted_at, created_at, updated_at,
      (SELECT coalesce(json_agg(json_build_object('at', e.created_at, 'from', ${label('e.from_status')}, 'to', ${label('e.to_status')},
        'by_student', e.by_account_id IS NOT NULL, 'note', e.note) ORDER BY e.created_at), '[]')
        FROM application_events e WHERE e.application_id = applications.id) AS history
    FROM applications WHERE ${where} ORDER BY created_at DESC ${newest === undefined ? sql`` : sql`LIMIT ${newest}`}`)).rows
export const applicationFacts = (p: ApplicationRow) => ({
  id: p.id,
  university: p.partner_name,
  course: p.course_title,
  campus: p.campus_name,
  intakeMonth: Number(p.intake_month),
  intakeYear: Number(p.intake_year),
  status: p.status,
  outcome: p.outcome,
  startedAt: iso(p.created_at),
  sentAt: iso(p.submitted_at),
  closedAt: iso(p.closed_at),
  papersDeletedAt: iso(p.papers_deleted_at),
  updatedAt: iso(p.updated_at),
  answers: p.answers ?? {},
  // Who at IEC made a change is not the student's data; the note is.
  history: p.history.map((e) => ({ at: iso(e.at), from: e.from, to: e.to, by: e.by_student ? 'you' : 'IEC', note: e.note })),
})
// The list of files, never the files (owner, 18 Dec 2026): at most 10 for each application.
export const documentsOf = async (db: Db, where: SQL) =>
  (await db.execute<{ original_name: string | null; doc_type: string; scan_status: string; application_id: string | null; by_staff: boolean; created_at: string }>(sql`
    SELECT original_name, doc_type, scan_status, application_id, uploaded_by_user_id IS NOT NULL AS by_staff, created_at
    FROM student_documents WHERE ${where} ORDER BY created_at DESC`)).rows.map((f) => ({
    name: f.original_name,
    kind: f.doc_type,
    check: f.scan_status,
    applicationId: f.application_id,
    uploadedBy: f.by_staff ? 'IEC' : 'you',
    uploadedAt: iso(f.created_at),
  }))

export const PRIVACY_INFORMATION = `Why IEC holds this data, who receives it, how long it is kept and your rights are in the privacy notice on ${siteUrl}`

// In place of the password check, for the staff privacy screen alone (src/leads/person.ts). A symbol, because no request
// body can hold one: a missing or wrong hash can never turn into this.
export const BY_STAFF = Symbol('by staff')

// `proof`: the hash the password was checked against, and only while this is still the stored one. Null when it is not,
// or the account is gone. `req` is the person's own: saved items are read with their rights.
export const exportPerson = async (req: PayloadRequest, { id }: Pick<Account, 'id'>, proof: string | typeof BY_STAFF) => {
  const { rows } = await req.payload.db.drizzle.execute<Row>(sql`
    SELECT id, kind, name, email, _verified, phone, country, level_wanted, intake_wanted, marketing_consent, marketing_consent_at,
      to_char(date_of_birth AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date_of_birth, last_signin_at, dormant_warned_at, dormant_delete_after,
      pending_email, pending_email_expires_at, reset_password_requested_at, created_at, updated_at,
      (SELECT coalesce(json_agg(s ORDER BY s.created_at DESC), '[]') FROM
        (SELECT created_at, expires_at FROM accounts_sessions WHERE _parent_id = accounts.id) s) AS sessions,
      (SELECT coalesce(json_agg(l ORDER BY l.at DESC), '[]') FROM
        (SELECT at, success FROM signin_log WHERE account_id = accounts.id ORDER BY at DESC LIMIT ${MAX_SIGN_INS}) l) AS sign_ins,
      (SELECT count(*)::int FROM signin_log WHERE account_id = accounts.id) AS sign_ins_total
    FROM accounts WHERE id = ${id} AND ${proof === BY_STAFF ? sql`true` : sql`hash = ${proof}`}`)
  const [a] = rows
  if (!a) return null

  // With the student's own rights, so the title of something that has left the site stays hidden here too.
  const { docs } = await req.payload.find({
    collection: 'saved-items',
    where: { account: { equals: id } },
    populate: { courses: { title: true }, scholarships: { title: true } },
    depth: 1,
    pagination: false,
    sort: '-createdAt',
    overrideAccess: false,
    req,
  })
  const saved = ({ course, scholarship, createdAt }: SavedItem) => {
    const item = course ?? scholarship
    return {
      kind: course ? 'course' : 'scholarship',
      id: typeof item === 'object' && item ? item.id : (item ?? null),
      title: typeof item === 'object' && item ? item.title : null, // null: no longer offered
      savedAt: createdAt,
    }
  }

  // Of other people only the name of who answered or held it. The Meet link is left out: other students use it too.
  const { rows: bookings } = await req.payload.db.drizzle.execute<{ starts_at: string; length: number; booked_at: string | null; by_staff: boolean; cancelled_at: string | null; adviser: string | null }>(sql`
    SELECT s.starts_at, s.length_minutes::int AS length, s.booked_at, s.booked_by_staff_id IS NOT NULL AS by_staff, s.cancelled_at, u.name AS adviser
    FROM consultation_slots s LEFT JOIN users u ON u.id = s.adviser_id WHERE s.booked_by_id = ${id} ORDER BY s.starts_at DESC`)
  const applications = await applicationRows(req.payload.db.drizzle, sql`student_id = ${id}`)
  // Quotes and sign-ups with this address (doc 07 7.2 step 7), once it is confirmed. A company person reads them here too,
  // though deleting the account leaves them (D-153).
  const ours = a._verified === true
  const address = String(a.email).toLowerCase()
  const leads = ours ? await leadsOf(req.payload.db.drizzle, address, MAX_QUOTES) : { quoteRequests: [], signups: [] }
  const quoteTotal = ours ? (await req.payload.db.drizzle.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM quote_requests WHERE email = ${address}`)).rows[0].n : 0
  const documents = await documentsOf(req.payload.db.drizzle, sql`student_id = ${id}`)
  const taken = [applications, leads, documents].reduce((n, part) => n + Buffer.byteLength(JSON.stringify(part)), 0)
  const room = Math.max(ONE_MESSAGE, MAX_MESSAGE_BYTES - taken)
  const { rows: messages } = await req.payload.db.drizzle.execute<{ created_at: string; own: boolean; staff: string | null; body: string; read_at: string | null }>(sql`
    SELECT * FROM (
      SELECT m.id, m.created_at, m.sender_account_id IS NOT NULL AS own, u.name AS staff, m.body, m.read_at,
        sum(octet_length(m.body)) OVER (ORDER BY m.created_at DESC, m.id DESC) AS bytes
      FROM messages m LEFT JOIN users u ON u.id = m.sender_user_id WHERE m.student_id = ${id}
    ) t WHERE bytes <= ${room} ORDER BY created_at DESC, id DESC`)
  // Doc 07 7.2 step 4: the companies this account is in.
  const { rows: companies } = await req.payload.db.drizzle.execute<{ name: string; member_role: string; created_at: string }>(sql`
    SELECT c.name, m.member_role, m.created_at FROM company_members m JOIN companies c ON c.id = m.company_id WHERE m.account_id = ${id} ORDER BY m.created_at`)
  const { rows: [{ total }] } = await req.payload.db.drizzle.execute<{ total: number }>(sql`SELECT count(*)::int AS total FROM messages WHERE student_id = ${id}`)

  return {
    exportedAt: new Date().toISOString(),
    privacyInformation: PRIVACY_INFORMATION,
    account: {
      id: a.id,
      kind: a.kind,
      name: a.name,
      email: a.email,
      emailConfirmed: a._verified === true,
      dateOfBirth: a.date_of_birth,
      phone: a.phone,
      country: a.country,
      levelWanted: a.level_wanted,
      intakeWanted: a.intake_wanted,
      marketingConsent: a.marketing_consent,
      marketingConsentAt: iso(a.marketing_consent_at),
      createdAt: iso(a.created_at),
      updatedAt: iso(a.updated_at),
      lastSigninAt: iso(a.last_signin_at),
      dormantWarnedAt: iso(a.dormant_warned_at),
      dormantDeleteAfter: iso(a.dormant_delete_after),
      pendingEmail: a.pending_email,
      pendingEmailExpiresAt: iso(a.pending_email_expires_at),
      passwordResetRequestedAt: iso(a.reset_password_requested_at),
    },
    savedItems: docs.map(saved),
    consultations: bookings.map((b) => ({
      startsAt: iso(b.starts_at),
      lengthMinutes: b.length,
      adviserName: b.adviser,
      bookedAt: iso(b.booked_at),
      bookedByStaff: b.by_staff, // for you, by IEC; not who it was
      withdrawnAt: iso(b.cancelled_at), // by IEC; one you cancelled yourself is not kept
    })),
    // Not listed: the copies of the name and email, which are always those of the account.
    applications: applications.map(applicationFacts),
    messages: {
      total,
      newest: messages.map((m) => ({ from: m.own ? 'you' : 'iec', senderName: m.staff, sentAt: iso(m.created_at), readAt: iso(m.read_at), text: m.body })),
    },
    companies: companies.map((c) => ({ company: c.name, role: c.member_role, since: iso(c.created_at) })), // step 4, like the messages
    documents, // doc 07 7.2 step 6
    // Doc 07 7.2 step 7: the same address, once confirmed.
    quoteRequests: { total: quoteTotal, newest: leads.quoteRequests },
    signups: leads.signups,
    sessions: a.sessions.map((s) => ({ createdAt: iso(s.created_at), expiresAt: iso(s.expires_at) })),
    signIns: { total: a.sign_ins_total, newest: a.sign_ins.map((s) => ({ at: iso(s.at), success: s.success })) },
  }
}

export type PersonExport = NonNullable<Awaited<ReturnType<typeof exportPerson>>>
