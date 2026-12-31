import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import { createHmac } from 'node:crypto'
import type { Payload } from 'payload'
import { emails } from '../accounts/emails'
import { inviteEmail } from '../companies/emails'
import { leadEmails } from '../leads/emails'

// A waiting email keeps only its kind and record ids (doc 07 4.8). What it says and whom it goes to is read when it is sent:
// null when there is nothing to say any more (withdrawn, joined, deleted, confirmed). A link that ran out still answers, with its
// `until`: the email is late then, and `mail` writes a line about it.
export type Ids = Record<string, string>
type Ready = { to: string | string[]; subject: string; html: string; until?: Date }
const row = async <T extends Record<string, unknown>>(payload: Payload, query: SQL) => (await payload.db.drizzle.execute<T>(query)).rows[0]

// The same link every time from what the row holds, so it can be made again. The row keeps only its hash, as before.
export const linkToken = (payload: Payload, ...about: string[]) => createHmac('sha256', payload.secret).update(['link', ...about].join(':')).digest('hex')
export const inviteToken = (payload: Payload, company: string, email: string, until: Date) => linkToken(payload, 'invite', company, email, String(until.getTime()))

export const newAddressToken = (payload: Payload, account: string, email: string, until: Date) => linkToken(payload, 'new-address', account, email, String(until.getTime()))

type Named = { email: string; name: string }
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
  staffChanged: async (payload, { id, what }) => {
    const u = await row<Named>(payload, sql`SELECT email, name FROM users WHERE id = ${id} AND deactivated_at IS NULL`)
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
    const m = await row<{ company: string; email: string; until: string }>(payload, sql`
      SELECT company_id AS company, invite_email AS email, invite_expires_at AS until FROM company_members WHERE id = ${id} AND account_id IS NULL`)
    if (!m) return null
    const until = new Date(m.until)
    return { to: m.email, ...inviteEmail(inviteToken(payload, m.company, m.email, until)), until }
  },
} satisfies Record<string, (payload: Payload, ids: Ids) => Promise<Ready | null>>
export type Kind = keyof typeof KINDS
