import { sql } from '@payloadcms/db-postgres'
import { createHash } from 'node:crypto'
import type { Db } from '../consultations/slots'

// What a company person may see, read straight from the tables: Payload's access rules keep company people out of
// `companies`, `company-members` and `quote-requests`, so every read here is scoped by the signed-in account.

export type Role = 'company_admin' | 'member'
export type Membership = { company: string; name: string; role: Role }
export type CompanyQuote = { id: string; sentAt: string; topic: string; status: string; note: string | null }
export type Member = { id: string; name: string | null; email: string; role: Role; joined: boolean; expiresAt: string | null; failedAt: string | null; you: boolean }

// Only the hash of an invite link is stored.
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null)

export const membershipsOf = async (db: Db, account: string): Promise<Membership[]> =>
  (await db.execute<Membership>(sql`
    SELECT c.id AS company, c.name, m.member_role AS role FROM company_members m JOIN companies c ON c.id = m.company_id
    WHERE m.account_id = ${account} ORDER BY c.name, c.id`)).rows

// The company's quotes with IEC's status and note (read only). Company admins only: the caller checks.
export const quotesOf = async (db: Db, company: string): Promise<CompanyQuote[]> =>
  (await db.execute<Record<string, unknown>>(sql`
    SELECT id, created_at, coalesce(topic_other, topic) AS topic, status, company_note FROM quote_requests
    WHERE company_id = ${company} ORDER BY created_at DESC, id DESC LIMIT 200`)).rows.map((r) => ({
    id: String(r.id),
    sentAt: iso(r.created_at)!,
    topic: String(r.topic),
    status: String(r.status),
    note: (r.company_note as string | null) ?? null,
  }))

// ponytail: no paging; a company has tens of people in Launch 1. Add paging if one passes a few hundred.
export const membersOf = async (db: Db, company: string, me: string): Promise<Member[]> =>
  (await db.execute<Record<string, unknown>>(sql`
    SELECT m.id, a.name, coalesce(a.email, m.invite_email) AS email, m.member_role, m.account_id, m.invite_expires_at, m.invite_failed_at
    FROM company_members m LEFT JOIN accounts a ON a.id = m.account_id
    WHERE m.company_id = ${company} ORDER BY m.account_id IS NULL, m.member_role, coalesce(a.email, m.invite_email)`)).rows.map((r) => ({
    id: String(r.id),
    name: (r.name as string | null) ?? null,
    email: String(r.email),
    role: r.member_role as Role,
    joined: r.account_id !== null,
    expiresAt: iso(r.invite_expires_at),
    failedAt: iso(r.invite_failed_at), // then that, and neither waiting nor ended
    you: r.account_id === me,
  }))

// Null when the account is not in that company. Another company's id answers the same as an unknown one.
export const roleIn = async (db: Db, company: string, account: string): Promise<Role | null> =>
  (await db.execute<{ member_role: Role }>(sql`
    SELECT member_role FROM company_members WHERE company_id = ${company} AND account_id = ${account}`)).rows[0]?.member_role ?? null

// Joined as a company admin with this address, or invited as one.
export const adminThere = async (db: Db, company: string, email: string) =>
  Boolean((await db.execute(sql`
    SELECT 1 FROM company_members m LEFT JOIN accounts a ON a.id = m.account_id
    WHERE m.company_id = ${company} AND m.member_role = 'company_admin' AND coalesce(a.email, m.invite_email) = ${email}`)).rowCount)

// For Sales only: companies that a quote may belong to, by the name (capitals do not count) or by somebody with one of
// these addresses. A hint: anybody can type any name and address into the quote form.
export type Like = { id: string; name: string; by_name: boolean }
export const companiesLike = async (db: Db, name: string, emails: string[]) =>
  (await db.execute<Like>(sql`
    SELECT id, name, lower(btrim(name)) = lower(btrim(${name})) AS by_name FROM companies
    WHERE lower(btrim(name)) = lower(btrim(${name})) OR id IN (
      SELECT m.company_id FROM company_members m LEFT JOIN accounts a ON a.id = m.account_id
      WHERE coalesce(a.email, m.invite_email) IN (${sql.join(emails.map((email) => sql`${email}`), sql`, `)}))
    ORDER BY by_name, name, id LIMIT 10`)).rows

// What the invite page shows before the button is pressed. Reads only: mail scanners open the link too.
// `has_account`: one that signs in with its own password. An unconfirmed student account at the address does not count:
// accepting deletes it (src/companies/endpoints.ts). `is_student`: accepting is refused.
export const inviteFor = async (db: Db, hash: string) =>
  (await db.execute<{ company_id: string; company: string; email: string; has_account: boolean; is_student: boolean }>(sql`
    SELECT c.id AS company_id, c.name AS company, m.invite_email AS email, EXISTS (SELECT 1 FROM accounts a WHERE a.email = m.invite_email AND (a.kind = 'company' OR a._verified)) AS has_account,
      EXISTS (SELECT 1 FROM accounts a WHERE a.email = m.invite_email AND a.kind = 'student' AND a._verified) AS is_student
    FROM company_members m JOIN companies c ON c.id = m.company_id
    WHERE m.invite_token_hash = ${hash} AND m.invite_expires_at > now() AND m.account_id IS NULL`)).rows[0] ?? null

// Part of the daily leads job (src/jobs/leads.ts). An invite nobody used holds an address that nobody proved: it goes
// a week after its link ended, so the company admin still sees it as ended for a while and can send it again.
export const EXPIRED_INVITE_GRACE_DAYS = 7
export const deleteExpiredInvites = async (db: Db, now = new Date()) =>
  (await db.execute(sql`
    DELETE FROM company_members WHERE account_id IS NULL
      AND invite_expires_at < ${now.toISOString()}::timestamptz - make_interval(days => ${EXPIRED_INVITE_GRACE_DAYS})`)).rowCount ?? 0
