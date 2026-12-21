import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import { APIError, createLocalReq, Forbidden, type Payload } from 'payload'
import { deletePerson } from '../accounts/deletePerson'
import { emails } from '../accounts/emails'
import { invalid, post } from '../accounts/endpoints'
import { fileAnswer } from '../accounts/exportPdf'
import { applicationFacts, applicationRows, BY_STAFF, documentsOf, exportPerson, MAX_QUOTES, PRIVACY_INFORMATION, type PersonExport } from '../accounts/exportPerson'
import { cleanEmail } from '../accounts/rules'
import { UUID } from '../collections/SavedItems'
import type { Db } from '../consultations/slots'
import { later } from '../later'
import { leadsOf, logPrivacy, notKeptByCompany } from './data'
import { adminOnlyTotp, allowed, noStore } from './endpoints'
import { cleanReference, emailError, referenceError } from './rules'

// Privacy requests of a person with an account, or whose account is gone (T1-22, doc 07 7.1 and 7.2). Everything is found
// by one exact address. The other half of the same screen, quotes and sign-ups alone, is `privacyEndpoint`.

const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null)

type AccountRow = { id: string; kind: 'student' | 'company'; name: string; email: string; confirmed: boolean; created_at: string; last_signin_at: string | null }
const accountOf = async (db: Db, where: SQL) =>
  (await db.execute<AccountRow>(sql`SELECT id, kind, name, email, _verified IS TRUE AS confirmed, created_at, last_signin_at FROM accounts WHERE ${where}`)).rows[0] ?? null

// What stays of a sent application after its account was deleted: the copied name and email are all that ties it to a person.
export const MAX_CASES = 100
const caseOf = (email: string) => sql`student_id IS NULL AND student_email = ${email}`
const caseIds = (email: string) => sql`SELECT id FROM applications WHERE ${caseOf(email)}`

const counts = async (db: Db, id: string) =>
  (
    await db.execute<Record<'savedItems' | 'messages' | 'consultations' | 'futureBookings' | 'draftApplications' | 'openApplications' | 'closedApplications' | 'signIns', number>>(sql`
      SELECT (SELECT count(*)::int FROM saved_items WHERE account_id = ${id}) AS "savedItems",
        (SELECT count(*)::int FROM messages WHERE student_id = ${id}) AS messages,
        (SELECT count(*)::int FROM signin_log WHERE account_id = ${id}) AS "signIns", b.*, a.*
      FROM (SELECT count(*)::int AS consultations, count(*) FILTER (WHERE starts_at > now() AND cancelled_at IS NULL)::int AS "futureBookings"
          FROM consultation_slots WHERE booked_by_id = ${id}) b,
        (SELECT count(*) FILTER (WHERE submitted_at IS NULL)::int AS "draftApplications", count(*) FILTER (WHERE submitted_at IS NOT NULL AND closed_at IS NULL)::int AS "openApplications",
          count(*) FILTER (WHERE submitted_at IS NOT NULL AND closed_at IS NOT NULL)::int AS "closedApplications" FROM applications WHERE student_id = ${id}) a`)
  ).rows[0]

// What the person leaves behind in each company, without a word about the other people in it.
const companiesOf = async (db: Db, id: string) =>
  (
    await db.execute<{ name: string; lastPerson: boolean; lastAdmin: boolean }>(sql`
      SELECT c.name, o.people = 0 AS "lastPerson", m.member_role = 'company_admin' AND o.people > 0 AND o.admins = 0 AS "lastAdmin"
      FROM company_members m JOIN companies c ON c.id = m.company_id,
        LATERAL (SELECT count(*) AS people, count(*) FILTER (WHERE member_role = 'company_admin') AS admins
          FROM company_members WHERE company_id = m.company_id AND account_id <> ${id}) o
      WHERE m.account_id = ${id} ORDER BY c.name, c.id`)
  ).rows

// `stays`: the same rule as step 6 of deletePerson, for enrolment proof that staff added to a sent application.
// `file`: only for one that opens; its random name is what the logged link takes.
// ANY(ARRAY(...)), not IN: beside the OR, IN makes Postgres read the whole table.
const papersOf = async (db: Db, email: string, id: string | null) =>
  (
    await db.execute<{ file: string | null; name: string | null; kind: string; check: string; by_staff: boolean; at: string; stays: boolean }>(sql`
      SELECT CASE WHEN d.scan_status = 'clean' THEN d.filename END AS file, d.original_name AS name, d.doc_type AS kind, d.scan_status AS check, d.uploaded_by_user_id IS NOT NULL AS by_staff,
        d.created_at AS at, d.doc_type = 'enrolment_proof' AND d.uploaded_by_user_id IS NOT NULL AND a.submitted_at IS NOT NULL AS stays
      FROM student_documents d LEFT JOIN applications a ON a.id = d.application_id
      WHERE d.student_id = ${id} OR d.application_id = ANY(ARRAY(${caseIds(email)})) ORDER BY d.created_at DESC, d.id`)
  ).rows.map(({ by_staff, at, ...d }) => ({ ...d, addedBy: by_staff ? 'IEC' : 'the student', addedAt: iso(at) }))

const invitesOf = async (db: Db, email: string) =>
  (
    await db.execute<{ company: string; member_role: string; created_at: string }>(sql`
      SELECT c.name AS company, m.member_role, m.created_at FROM company_members m JOIN companies c ON c.id = m.company_id
      WHERE m.account_id IS NULL AND m.invite_email = ${email} ORDER BY m.created_at`)
  ).rows.map((i) => ({ company: i.company, role: i.member_role, since: iso(i.created_at) }))

// Kinds, counts and dates. No name of the person, and nothing about anyone else.
export const findPerson = async (db: Db, email: string) => {
  const account = await accountOf(db, sql`email = ${email}`)
  const { rows: cases } = await db.execute<{ id: string; submitted_at: string; closed_at: string | null; outcome: string | null }>(sql`
    SELECT id, submitted_at, closed_at, outcome FROM applications WHERE ${caseOf(email)} ORDER BY created_at DESC`)
  const { rows: quotes } = await db.execute<{ id: string; created_at: string; status: string; stays: boolean }>(sql`
    SELECT id, created_at, status, NOT ${notKeptByCompany} AS stays FROM quote_requests WHERE email = ${email} ORDER BY created_at`)
  const { rows: signups } = await db.execute<{ id: string; pillar: string; created_at: string; confirmed: boolean }>(sql`
    SELECT id, pillar, created_at, confirmed_at IS NOT NULL AS confirmed FROM signups WHERE email = ${email} ORDER BY created_at`)
  return {
    account: account && {
      id: account.id,
      kind: account.kind,
      emailConfirmed: account.confirmed,
      createdAt: iso(account.created_at),
      lastSigninAt: iso(account.last_signin_at),
      counts: await counts(db, account.id),
      companies: await companiesOf(db, account.id),
    },
    papers: await papersOf(db, email, account?.id ?? null),
    caseRecords: cases.map((c) => ({ id: c.id, sentAt: iso(c.submitted_at), closedAt: iso(c.closed_at), outcome: c.outcome })),
    companyInvites: (await invitesOf(db, email)).length,
    quoteRequests: quotes.map((r) => ({ id: r.id, createdAt: iso(r.created_at)!, status: r.status, stays: r.stays })),
    signups: signups.map((r) => ({ id: r.id, pillar: r.pillar, createdAt: iso(r.created_at)!, confirmed: r.confirmed })),
  }
}

const NOT_CONFIRMED =
  'The account with this address was never confirmed, so someone else may have made it. Its name and date of birth are left out of this file.'
const NOTHING: Omit<PersonExport, 'exportedAt' | 'privacyInformation' | 'account' | 'quoteRequests' | 'signups'> = {
  savedItems: [],
  consultations: [],
  applications: [],
  messages: { total: 0, newest: [] },
  companies: [],
  documents: [],
  sessions: [],
  signIns: { total: 0, newest: [] },
}

// The person's own file, through the same code, plus what is tied to the address alone: the Admin has confirmed that the
// request came from it, so quotes and sign-ups are in it for a company person and an unconfirmed account too.
export const exportForStaff = async (payload: Payload, email: string) => {
  const db = payload.db.drizzle
  const account = await accountOf(db, sql`email = ${email}`)
  // As the person, not as the Admin, who may read titles that have left the site.
  const own = account && (await createLocalReq({ user: { id: account.id, kind: account.kind, collection: 'accounts' } as never }, payload))
  const person = own && (await exportPerson(own, account, BY_STAFF)) // null: deleted a moment ago
  const facts = person?.account ?? null
  const leads = await leadsOf(db, email, MAX_QUOTES)
  const cases = await applicationRows(db, caseOf(email), MAX_CASES)
  const { rows: [total] } = await db.execute<{ quotes: number; cases: number }>(sql`
    SELECT (SELECT count(*)::int FROM quote_requests WHERE email = ${email}) AS quotes, (SELECT count(*)::int FROM applications WHERE ${caseOf(email)}) AS cases`)
  return {
    ...(person ?? { exportedAt: new Date().toISOString(), privacyInformation: PRIVACY_INFORMATION, ...NOTHING }),
    ...(facts && !facts.emailConfirmed ? { privacyInformation: `${PRIVACY_INFORMATION}. ${NOT_CONFIRMED}` } : {}),
    account: facts && (facts.emailConfirmed ? facts : { ...facts, name: null, dateOfBirth: null }),
    documents: [...(person?.documents ?? []), ...(await documentsOf(db, sql`application_id IN (${caseIds(email)})`))],
    quoteRequests: { total: total.quotes, newest: leads.quoteRequests },
    signups: leads.signups,
    companyInvites: await invitesOf(db, email),
    caseRecords: {
      total: total.cases,
      newest: cases.map((c) => {
        const { history, ...rest } = applicationFacts(c)
        // Who made each step is not known any more: the link to the student was blanked with the account.
        return { studentName: c.student_name, studentEmail: c.student_email, ...rest, history: history.map(({ at, from, to, note }) => ({ at, from, to, note })) }
      }),
    },
  }
}
export type StaffExport = Awaited<ReturnType<typeof exportForStaff>>

const ACTIONS = ['find', 'export', 'delete'] as const

// The account exactly as `find` showed it, asked by deletePerson under its lock. The id and the address are not enough: a new sign-up at an address nobody
// confirmed reuses the row (accounts/endpoints.ts), so the same id can be the real owner by now. That resets `created_at`.
// Compared as text, to the millisecond the column keeps, so no odd date from a body reaches the database as a date.
const CREATED_AT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/
const asFound = (email: string, { emailConfirmed, createdAt }: Record<string, unknown>) =>
  sql`email = ${email} AND (_verified IS TRUE) = ${emailConfirmed} AND to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') = ${createdAt}`

// JSON only. Admin with 2-step passed, and the tick, for every action. The body is read first, so a bad one is 400 or 415
// whoever sends it.
export const personPrivacyEndpoint = noStore(post('/leads/privacy/person', async (req, body) => {
  if (!(await allowed(adminOnlyTotp, req))) throw new Forbidden(req.t)
  const { payload } = req
  const db = payload.db.drizzle
  const email = cleanEmail(body.email)
  const { action, format } = body
  invalid({
    email: emailError(body.email),
    action: ACTIONS.includes(action as never) ? null : 'Choose find, export or delete.',
    requestCameFromThisAddress: body.requestCameFromThisAddress === true ? null : 'Confirm that the request came from this address.',
    format: action !== 'export' || format === 'json' || format === 'pdf' ? null : 'Choose json or pdf.',
    account: action !== 'delete' || (typeof body.account === 'string' && UUID.test(body.account) && typeof body.emailConfirmed === 'boolean' && typeof body.createdAt === 'string' && CREATED_AT.test(body.createdAt)) ? null : 'Find the person first.',
    typedAgain: action !== 'delete' || cleanEmail(body.typedAgain) === email ? null : 'Type the same address again.',
    reference: action === 'find' ? null : referenceError(body.reference),
  })
  const by = req.user!.id as string
  // One server log line for each action, refused and failed ones too: never a name or an address. The lasting record of an export or
  // a delete is `privacy_log`.
  const record = (account: string | null, outcome: 'done' | 'refused' | 'failed' = 'done') =>
    payload.logger.info({ msg: 'staff privacy screen', action, by, account, outcome })
  const reference = cleanReference(body.reference)

  if (action === 'find') {
    const found = await findPerson(db, email)
    record(found.account?.id ?? null)
    return Response.json(found)
  }
  if (action === 'export') {
    let account: string | null = null
    let outcome: 'done' | 'failed' = 'failed' // when anything below throws
    try {
      const data = await exportForStaff(payload, email)
      account = (data.account?.id as string | undefined) ?? null
      const file = await fileAnswer(data, format as 'json' | 'pdf', 'iec-privacy-request')
      await db.execute(logPrivacy({ by, reference, account, action, format: format as string })) // no row, no file
      outcome = 'done'
      return file
    } finally {
      record(account, outcome)
    }
  }
  const id = body.account as string
  const account = await accountOf(db, sql`id = ${id}`) // only for the email afterwards: what may be deleted is asked under the lock
  let outcome: 'done' | 'refused' | 'failed' = 'failed' // when deletePerson throws
  try {
    outcome = (await deletePerson(payload, id, { onlyIf: asFound(email, body), log: logPrivacy({ by, reference, account: id, action: 'delete' }) })) ? 'done' : 'refused'
  } finally {
    record(id, outcome)
  }
  if (outcome !== 'done') throw new APIError('This account is gone or has changed since you searched. Nothing was deleted now. Search again.', 409)
  // The same email as after deleting it oneself. Not to an address nobody confirmed: the name in it may be a stranger's.
  if (account && body.emailConfirmed) {
    const { name, kind } = account
    later(payload, () => payload.sendEmail({ to: email, ...(kind === 'company' ? emails.companyAccountDeleted : emails.accountDeleted)(name) }))
  }
  return Response.json({ message: 'The account was deleted.' })
}))
