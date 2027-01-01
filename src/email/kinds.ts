import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import { createHmac } from 'node:crypto'
import type { Payload } from 'payload'
import { emails } from '../accounts/emails'
import { inviteEmail } from '../companies/emails'
import { irishTime } from '../consultations/rules'
import { leadEmails } from '../leads/emails'

// A waiting email keeps only its kind and record ids (doc 07 4.8). What it says and whom it goes to is read when it is sent:
// null when there is nothing to say any more (withdrawn, joined, deleted, confirmed). A link that ran out still answers, with its
// `until`: the email is late then, and `mail` writes a line about it. `failed`: an earlier email about it was given up.
export type Ids = Record<string, string>
type Ready = { to: string | string[]; subject: string; html: string; until?: Date; failed?: boolean }
const row = async <T extends Record<string, unknown>>(payload: Payload, query: SQL) => (await payload.db.drizzle.execute<T>(query)).rows[0]

// The same link every time from what the row holds, so it can be made again. The row keeps only its hash, as before.
export const linkToken = (payload: Payload, ...about: string[]) => createHmac('sha256', payload.secret).update(['link', ...about].join(':')).digest('hex')
export const inviteToken = (payload: Payload, company: string, email: string, until: Date) => linkToken(payload, 'invite', company, email, String(until.getTime()))

export const newAddressToken = (payload: Payload, account: string, email: string, until: Date) => linkToken(payload, 'new-address', account, email, String(until.getTime()))

export const newsToken = (payload: Payload, email: string, pillar: string, at: Date) => linkToken(payload, 'news', email, pillar, String(at.getTime()))

type Named = { email: string; name: string }
// The emails about a consultation. `ids`: the time, and the student or the Adviser. A time is booked once at most and its row stays, so
// it tells whether this is still true: `booked`, the person has the time; otherwise it was cancelled. Over at its start.
type AboutTime = 'slotBooked' | 'bookedForYou' | 'consultationChanged' | 'bookingCancelled' | 'cancelledForYou' | 'slotWithdrawn'
const aboutTime = (what: AboutTime, booked: boolean) => async (payload: Payload, { time, student, adviser }: Ids): Promise<Ready | null> => {
  const p = await row<Named & { at: string }>(payload, student
    ? sql`SELECT a.email, a.name, s.starts_at AS at FROM consultation_slots s, accounts a WHERE s.id = ${time} AND a.id = ${student}
        AND ${booked ? sql`s.cancelled_at IS NULL AND s.booked_by_id = a.id` : sql`s.cancelled_at IS NOT NULL`}`
    : sql`SELECT u.email, u.name, s.starts_at AS at FROM consultation_slots s JOIN users u ON u.id = s.adviser_id WHERE s.id = ${time} AND u.id = ${adviser} AND u.deactivated_at IS NULL
        AND ${booked ? sql`s.cancelled_at IS NULL AND s.booked_by_id IS NOT NULL` : sql`s.cancelled_at IS NOT NULL`}`)
  return p ? { to: p.email, ...emails[what](p.name, irishTime(p.at), student ? 'student' : 'staff'), until: new Date(p.at) } : null
}
export const KINDS = {
  confirm: async (payload, { id }) => {
    const a = await row<{ email: string; token: string | null }>(payload, sql`SELECT email, _verificationtoken AS token FROM accounts WHERE id = ${id} AND _verified IS NOT TRUE`)
    return a?.token ? { to: a.email, ...emails.confirm(a.token) } : null
  },
  alreadyRegistered: async (payload, { id }) => {
    const a = await row<Named>(payload, sql`SELECT email, name FROM accounts WHERE id = ${id}`)
    return a ? { to: a.email, ...emails.alreadyRegistered(a.name) } : null
  },
  resetPassword: async (payload, { id }) => {
    const a = await row<Named & { token: string; until: string }>(payload, sql`
      SELECT email, name, reset_password_token AS token, reset_password_expiration AS until FROM accounts WHERE id = ${id} AND reset_password_token IS NOT NULL`)
    return a ? { to: a.email, ...emails.resetPassword(a.name, a.token), until: new Date(a.until) } : null
  },
  emailChangeAsked: async (payload, { id }) => {
    const a = await row<Named>(payload, sql`SELECT email, name FROM accounts WHERE id = ${id} AND pending_email_expires_at > now()`)
    return a ? { to: a.email, ...emails.emailChangeAsked(a.name) } : null
  },
  newAddress: async (payload, { id }) => {
    const a = await row<{ email: string; until: string; owner: string | null }>(payload, sql`
      SELECT a.pending_email AS email, a.pending_email_expires_at AS until, t.name AS owner FROM accounts a LEFT JOIN accounts t ON t.email = a.pending_email AND t._verified
      WHERE a.id = ${id} AND a.pending_email IS NOT NULL`)
    if (!a) return null
    const until = new Date(a.until)
    return { to: a.email, ...(a.owner ? emails.alreadyRegistered(a.owner) : emails.confirmNewEmail(newAddressToken(payload, id, a.email, until))), until }
  },
  staffReset: async (payload, { id }) => {
    const u = await row<Named & { token: string; until: string }>(payload, sql`
      SELECT email, name, reset_password_token AS token, reset_password_expiration AS until FROM users WHERE id = ${id} AND deactivated_at IS NULL AND reset_password_token IS NOT NULL`)
    return u ? { to: u.email, ...emails.staffReset(u.name, u.token), until: new Date(u.until) } : null
  },
  // Also to somebody who is switched off: see `guardStaffChange`.
  staffChanged: async (payload, { id, what }) => {
    const u = await row<Named>(payload, sql`SELECT email, name FROM users WHERE id = ${id}`)
    return u ? { to: u.email, ...emails.staffChanged(u.name, what) } : null
  },
  // One for each Adviser: with the message alone as the id they would replace each other.
  messageForStaff: async (payload, { message, user }) => {
    const u = await row<Named>(payload, sql`SELECT u.email, u.name FROM users u, messages m WHERE u.id = ${user} AND u.deactivated_at IS NULL AND m.id = ${message} AND m.read_at IS NULL`)
    return u ? { to: u.email, ...emails.newMessage(u.name, 'staff') } : null
  },
  messageForStudent: async (payload, { message }) => {
    const a = await row<Named>(payload, sql`SELECT a.email, a.name FROM accounts a JOIN messages m ON m.student_id = a.id WHERE m.id = ${message} AND m.read_at IS NULL`)
    return a ? { to: a.email, ...emails.newMessage(a.name, 'student') } : null
  },
  quoteAlert: async () => (process.env.SALES_ALERT_EMAIL ? { to: process.env.SALES_ALERT_EMAIL, ...leadEmails.quoteAlert() } : null),
  invite: async (payload, { id }) => {
    const m = await row<{ company: string; email: string; until: string; failed: boolean }>(payload, sql`
      SELECT company_id AS company, invite_email AS email, invite_expires_at AS until, invite_failed_at IS NOT NULL AS failed FROM company_members WHERE id = ${id} AND account_id IS NULL`)
    if (!m) return null
    const until = new Date(m.until)
    return { to: m.email, ...inviteEmail(inviteToken(payload, m.company, m.email, until)), until, failed: m.failed }
  },
  // With the status: a newer change is an email of its own, and one that was undone is none.
  somethingChanged: async (payload, { id, status }) => {
    const a = await row<{ email: string }>(payload, sql`SELECT student_email AS email FROM applications WHERE id = ${id} AND status = ${status} AND student_id IS NOT NULL`)
    return a ? { to: a.email, ...emails.somethingChanged() } : null
  },
  // One email to all Admins.
  applicationWaits: async (payload, { id }) => {
    const u = await row<{ all: string[] | null }>(payload, sql`
      SELECT array_agg(email::text) AS all FROM users WHERE role = 'admin' AND deactivated_at IS NULL AND EXISTS (SELECT 1 FROM applications WHERE id = ${id} AND status = 'sent_to_iec')`)
    return u?.all ? { to: u.all, ...emails.applicationWaits() } : null
  },
  confirmSignup: async (payload, { id }) => {
    const s = await row<{ email: string; pillar: string; marketing: boolean; at: string }>(payload, sql`
      SELECT email, pillar, marketing_consent AS marketing, created_at AS at FROM signups WHERE id = ${id} AND confirmed_at IS NULL`)
    return s ? { to: s.email, ...leadEmails.confirmSignup(newsToken(payload, s.email, s.pillar, new Date(s.at)), s.marketing) } : null
  },
  slotBooked: aboutTime('slotBooked', true),
  bookedForYou: aboutTime('bookedForYou', true),
  consultationChanged: aboutTime('consultationChanged', true),
  bookingCancelled: aboutTime('bookingCancelled', false),
  cancelledForYou: aboutTime('cancelledForYou', false),
  slotWithdrawn: aboutTime('slotWithdrawn', false),
} satisfies Record<string, (payload: Payload, ids: Ids) => Promise<Ready | null>>
export type Kind = keyof typeof KINDS
// From the 81st email of a day these go out after midnight: what they tell stands on the person's page already (E4).
export const LATER: Kind[] = ['somethingChanged', 'messageForStaff', 'messageForStudent', 'applicationWaits', 'confirmSignup']
