import { sql } from '@payloadcms/db-postgres'
import type { PayloadRequest } from 'payload'
import type { Answers } from '../applications/answers'
import type { Account, SavedItem } from '../payload-types'
import { siteUrl } from '../siteUrl'

// Everything held about a person, for themselves (doc 07 7.2, T1-33; GDPR Articles 15 and 20). Grows with deletePerson:
// test/security.export.test.ts fails on a new table or a new accounts column until it is added here or named as withheld.

// Sign-in tries are not limited (src/signInLog.ts) and Vercel refuses an answer over 4.5 MB, so only the newest are listed.
export const MAX_SIGN_INS = 10_000

type Row = Record<string, string | boolean | null> & {
  sessions: { created_at: string | null; expires_at: string }[]
  sign_ins: { at: string; success: boolean }[]
  sign_ins_total: number
}
type ApplicationRow = Record<'id' | 'partner_name' | 'course_title' | 'campus_name' | 'status' | 'created_at' | 'updated_at', string> &
  Record<'submitted_at' | 'closed_at' | 'outcome' | 'papers_deleted_at', string | null> & {
    intake_month: string
    intake_year: string
    answers: Answers | null
    history: { at: string; from: string; to: string; by_student: boolean; note: string | null }[]
  }
// The words for a status, as the student sees them; the key itself if it has none.
const label = (column: string) => sql`coalesce((SELECT label FROM site_settings_application_statuses WHERE key = ${sql.raw(column)} LIMIT 1), ${sql.raw(column)})`
const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null)

// `hash`: only while this is still the stored password. Null when it is not, or the account is gone.
export const exportPerson = async (req: PayloadRequest, { id }: Account, hash: string) => {
  const { rows } = await req.payload.db.drizzle.execute<Row>(sql`
    SELECT id, kind, name, email, _verified, phone, country, level_wanted, intake_wanted, marketing_consent, marketing_consent_at,
      to_char(date_of_birth AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date_of_birth, last_signin_at, dormant_warned_at,
      pending_email, pending_email_expires_at, reset_password_requested_at, created_at, updated_at,
      (SELECT coalesce(json_agg(s ORDER BY s.created_at DESC), '[]') FROM
        (SELECT created_at, expires_at FROM accounts_sessions WHERE _parent_id = accounts.id) s) AS sessions,
      (SELECT coalesce(json_agg(l ORDER BY l.at DESC), '[]') FROM
        (SELECT at, success FROM signin_log WHERE account_id = accounts.id ORDER BY at DESC LIMIT ${MAX_SIGN_INS}) l) AS sign_ins,
      (SELECT count(*)::int FROM signin_log WHERE account_id = accounts.id) AS sign_ins_total
    FROM accounts WHERE id = ${id} AND hash = ${hash}`)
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

  const { rows: applications } = await req.payload.db.drizzle.execute<ApplicationRow>(sql`
    SELECT id, partner_name, course_title, campus_name, intake_month, intake_year, ${label('status')} AS status, answers,
      submitted_at, closed_at, outcome, papers_deleted_at, created_at, updated_at,
      (SELECT coalesce(json_agg(json_build_object('at', e.created_at, 'from', ${label('e.from_status')}, 'to', ${label('e.to_status')},
        'by_student', e.by_account_id IS NOT NULL, 'note', e.note) ORDER BY e.created_at), '[]')
        FROM application_events e WHERE e.application_id = applications.id) AS history
    FROM applications WHERE student_id = ${id} ORDER BY created_at DESC`)

  return {
    exportedAt: new Date().toISOString(),
    privacyInformation: `Why IEC holds this data, who receives it, how long it is kept and your rights are in the privacy notice on ${siteUrl}`,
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
      pendingEmail: a.pending_email,
      pendingEmailExpiresAt: iso(a.pending_email_expires_at),
      passwordResetRequestedAt: iso(a.reset_password_requested_at),
    },
    savedItems: docs.map(saved),
    // Not listed: the copies of the name and email, which are always those of the account.
    applications: applications.map((p) => ({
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
    })),
    sessions: a.sessions.map((s) => ({ createdAt: iso(s.created_at), expiresAt: iso(s.expires_at) })),
    signIns: { total: a.sign_ins_total, newest: a.sign_ins.map((s) => ({ at: iso(s.at), success: s.success })) },
  }
}

export type PersonExport = NonNullable<Awaited<ReturnType<typeof exportPerson>>>
