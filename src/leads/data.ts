import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import type { Payload } from 'payload'
import { cleanEmail } from '../accounts/rules'
import { found, holdToCap, notKeptByCompany, RULES, type Counts, type Periods } from '../jobs/due'

export { notKeptByCompany }

type Db = Pick<PostgresAdapter['drizzle'], 'execute'>

// Everything held about one email address in the two lead tables, for the privacy tool (T1-22, doc 07 7.1) and the
// student's own data download (7.2 step 7). Column lists are written out: a new column is not shown until added here
// (test/security.leads.test.ts fails on one).
export type LeadRows = {
  quoteRequests: {
    id: string
    companyName: string
    contactName: string
    email: string
    teamSize: number | null
    topic: string
    topicOther: string | null
    message: string | null
    status: string
    pillar: string
    actedOn: string | null
    createdAt: string
  }[]
  signups: { id: string; email: string; pillar: string; isAdult: boolean; marketingConsent: boolean; confirmedAt: string | null; createdAt: string }[]
}

const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null)

// `newestQuotes`: only that many quote requests, the newest first (the student's download has a size budget). Without it
// all of them, oldest first.
export const leadsOf = async (db: Db, address: string, newestQuotes?: number): Promise<LeadRows> => {
  const email = cleanEmail(address)
  const quotes = await db.execute<Record<string, string | number | null>>(sql`
    SELECT id, company_name, contact_name, email, team_size, topic, topic_other, message, status, pillar, acted_on, created_at
    FROM quote_requests WHERE email = ${email}
    ${newestQuotes === undefined ? sql`ORDER BY created_at` : sql`ORDER BY created_at DESC, id DESC LIMIT ${newestQuotes}`}`)
  const signups = await db.execute<Record<string, string | boolean | null>>(sql`
    SELECT id, email, pillar, is_adult, marketing_consent, confirmed_at, created_at FROM signups WHERE email = ${email} ORDER BY created_at`)
  return {
    quoteRequests: quotes.rows.map((r) => ({
      id: String(r.id),
      companyName: String(r.company_name),
      contactName: String(r.contact_name),
      email: String(r.email),
      teamSize: r.team_size === null ? null : Number(r.team_size),
      topic: String(r.topic),
      topicOther: (r.topic_other as string | null) ?? null,
      message: (r.message as string | null) ?? null,
      status: String(r.status),
      pillar: String(r.pillar),
      actedOn: iso(r.acted_on),
      createdAt: iso(r.created_at)!,
    })),
    signups: signups.rows.map((r) => ({
      id: String(r.id),
      email: String(r.email),
      pillar: String(r.pillar),
      isAdult: r.is_adult === true,
      marketingConsent: r.marketing_consent === true,
      confirmedAt: iso(r.confirmed_at),
      createdAt: iso(r.created_at)!,
    })),
  }
}

// Inside the caller's transaction.
export const deleteLeadsOf = async (db: Db, address: string): Promise<{ quoteRequests: number; signups: number }> => {
  const email = cleanEmail(address)
  const quoteRequests = (await db.execute(sql`DELETE FROM quote_requests WHERE email = ${email} AND ${notKeptByCompany}`)).rowCount ?? 0
  const signups = (await db.execute(sql`DELETE FROM signups WHERE email = ${email}`)).rowCount ?? 0
  return { quoteRequests, signups }
}

export const eraseLeadsOf = (payload: Payload, address: string) => payload.db.drizzle.transaction((tx) => deleteLeadsOf(tx, address))

// The record of privacy requests (`privacy_log`, src/db/tables.ts): ids, never a name or an address. `by` comes from the session.
type PrivacyAction = { by: string; reference: string; account: string | null | SQL; action: 'export' | 'delete'; format?: string; counts?: object }
export const logPrivacy = ({ by, reference, account, action, format, counts }: PrivacyAction): SQL => sql`
  INSERT INTO privacy_log (user_id, action, format, account_id, counts, reference)
  VALUES (${by}, ${action}, ${format ?? null}, ${account}, ${counts ? JSON.stringify(counts) : null}::jsonb, ${reference})`

export type PrivacyLogRow = { id: string; at: string; by: string | null; action: 'export' | 'delete'; format: string | null; account_id: string | null; counts: { quoteRequests: number; signups: number } | null; reference: string }
export const privacyLogOf = async (db: Db) =>
  (
    await db.execute<PrivacyLogRow>(sql`
      SELECT l.id, l.at, u.name AS by, l.action, l.format, l.account_id, l.counts, l.reference FROM privacy_log l LEFT JOIN users u ON u.id = l.user_id
      ORDER BY l.id DESC LIMIT 50`)
  ).rows

const PILLARS = ['2', '3', '5'] // the lists that exist now; any other pillar with rows is added to the answer
const STATUSES = ['new', 'contacted', 'won', 'lost']

// Clicks on short links (src/site/go.ts) by the kind of link: all time and the last 30 days. Numbers only: no link, page, name or address.
// One pass over click_daily, which grows by one row per link, page and day and is kept for ever (doc 07 4.7).
export const CLICKS_SQL = `
  SELECT CASE WHEN s.id IS NULL THEN 'removed' ELSE coalesce(s.kind::text, 'no kind') END AS kind, sum(c.count)::int AS total, coalesce(sum(c.count) FILTER (WHERE c.day >= current_date - 30), 0)::int AS last30
  FROM click_daily c LEFT JOIN short_links s ON s.id = c.short_link_id GROUP BY 1`

export const ACCOUNTS_SQL = 'SELECT kind::text, count(*)::int AS n FROM accounts GROUP BY kind'
// Every status of the site settings, in their order, then any that only old applications still have.
export const APPLICATIONS_SQL = `
  SELECT coalesce(s.key, a.status) AS status, coalesce(a.n, 0) AS n
  FROM (SELECT key, min(_order) AS place FROM site_settings_application_statuses GROUP BY key) s
  FULL JOIN (SELECT status, count(*)::int AS n FROM applications GROUP BY status) a ON a.status = s.key
  ORDER BY s.place, 1`

// The counts screen (T1-21): numbers only, no names and no money.
export const leadCounts = async (payload: Payload) => {
  const db = payload.db.drizzle
  const quotes = await db.execute<{ status: string; n: number }>(sql`SELECT status, count(*)::int AS n FROM quote_requests GROUP BY status`)
  const lists = await db.execute<{ pillar: string; total: number; confirmed: number }>(
    sql`SELECT pillar, count(*)::int AS total, count(confirmed_at)::int AS confirmed FROM signups GROUP BY pillar`,
  )
  const quotesByStatus = Object.fromEntries(STATUSES.map((s) => [s, quotes.rows.find((r) => r.status === s)?.n ?? 0]))
  const signupsByPillar = Object.fromEntries(
    [...new Set([...PILLARS, ...lists.rows.map((r) => r.pillar)])].sort().map((p) => {
      const row = lists.rows.find((r) => r.pillar === p)
      return [p, { total: row?.total ?? 0, confirmed: row?.confirmed ?? 0 }]
    }),
  )
  const clicks = await db.execute<{ kind: string; total: number; last30: number }>(sql.raw(CLICKS_SQL))
  const clicksByKind = Object.fromEntries(clicks.rows.sort((x, y) => x.kind.localeCompare(y.kind)).map((r) => [r.kind, { total: r.total, last30Days: r.last30 }]))
  const accounts = await db.execute<{ kind: string; n: number }>(sql.raw(ACCOUNTS_SQL))
  const accountsByKind = { student: 0, company: 0, ...Object.fromEntries(accounts.rows.map((r) => [r.kind, r.n])) }
  const applications = await db.execute<{ status: string; n: number }>(sql.raw(APPLICATIONS_SQL))
  const applicationsByStatus: Record<string, number> = Object.fromEntries(applications.rows.map((r) => [r.status, r.n]))
  return { quotesByStatus, signupsByPillar, clicksByKind, accountsByKind, applicationsByStatus }
}

// The leads job (doc 07 4.3, D-146, D-162); which rows are due is in src/jobs/due.ts. Expired invites are not part of this run
// or its cap: see deleteExpiredInvites.
// The cap: more than 50 rows or a tenth of the table, whichever is larger, in either table, and the whole run is rolled
// back. Each table is counted in the very statement that deletes from it, so the number checked is the number removed
// even when rows arrive meanwhile. `allowed`: the counts of a stopped run an Admin confirmed (src/jobs/stopped.ts).
export const deleteOldLeads = async (payload: Payload, now = new Date(), allowed?: Counts) => {
  const periods = (await payload.findGlobal({ slug: 'retention-settings' })) as Periods
  return payload.db.drizzle.transaction(async (tx) => {
    const run = async (kind: 'quoteRequests' | 'signups') => {
      const { table, where } = RULES[kind]
      const name = sql.identifier(table)
      const { rows } = await tx.execute<{ found: number; rows: number }>(sql`
        WITH total AS (SELECT count(*)::int AS n FROM ${name}),
             gone AS (DELETE FROM ${name} WHERE ${where(now, periods)} RETURNING 1)
        SELECT (SELECT count(*) FROM gone)::int AS found, (SELECT n FROM total) AS rows`)
      return found(kind, rows[0].found, rows[0].rows, allowed)
    }
    const quoteRequests = await run('quoteRequests')
    const signups = await run('signups')
    holdToCap({ quoteRequests, signups }) // throws, which rolls both back
    return { quoteRequests: quoteRequests.found, signups: signups.found }
  })
}
