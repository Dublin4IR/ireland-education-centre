import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'

type Db = Pick<PostgresAdapter['drizzle'], 'execute'>

// What each clean-up deletes, written once: the job, its cap, the check under each row's lock and the number an Admin types
// before a shorter period is saved (src/globals/RetentionSettings.ts) all use the same rule, so they cannot disagree.
// `now` is always given, never the database's clock, so a test can stand on the exact day. "Older than", not "at": a row
// exactly as old as the period stays until the next run.
export type Periods = Record<
  'tier1Months' | 'tier2Months' | 'leadsMonths' | 'unconfirmedAccountDays' | 'signinLogMonths' | 'dormantAccountMonths' | 'dormantWarningDays' | 'emptyCompanyMonths',
  number
>
type Where = (now: Date, p: Periods) => SQL
// `tonight`: when an earlier job of the same night makes more rows due. For the number an Admin types, not for the job.
type Rule = { table: string; words: string; where: Where; tonight?: Where }

const at = (now: Date) => sql`${now.toISOString()}::timestamptz`
const months = (now: Date, n: number) => sql`${at(now)} - make_interval(months => ${n}::int)`
const days = (now: Date, n: number) => sql`${at(now)} - make_interval(days => ${n}::int)`

// A quote that became a company stays with it once someone has joined that company (doc 07 7.1, D-162). Before that
// it is an ordinary lead: an invite nobody accepted keeps nothing. Used as is in every delete of quote requests.
export const notKeptByCompany = sql`(company_id IS NULL OR NOT EXISTS (
  SELECT 1 FROM company_members m WHERE m.company_id = quote_requests.company_id AND m.account_id IS NOT NULL))`

// Doc 07 7.1 (D-151, D-153). Someone who never signed in counts from the day the account was made. Students who never
// confirmed their email belong to the unconfirmed-accounts job. A sent application that is still open keeps the account;
// an unsent draft does not. A consultation to come keeps it too: staff can book one for a person who only phones.
export const unused = (now: Date, p: Periods) => sql`(kind = 'company' OR _verified)
  AND (last_signin_at < ${months(now, p.dormantAccountMonths)} OR (last_signin_at IS NULL AND accounts.created_at < ${months(now, p.dormantAccountMonths)}))
  AND NOT EXISTS (SELECT 1 FROM applications o WHERE o.student_id = accounts.id AND o.submitted_at IS NOT NULL AND o.closed_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM consultation_slots c WHERE c.booked_by_id = accounts.id AND c.starts_at > ${at(now)} AND c.cancelled_at IS NULL)`

// Someone has joined the company, or may still join by an open invite.
export const companyInUse = (now: Date) => sql`EXISTS (
  SELECT 1 FROM company_members m WHERE m.company_id = companies.id AND (m.account_id IS NOT NULL OR coalesce(m.invite_expires_at, 'infinity') > ${at(now)}))`

// How long a quote is kept, without asking whether a company still holds it.
export const oldQuote = (now: Date, p: Periods) => sql`((acted_on IS NULL AND created_at < ${months(now, p.leadsMonths)}) OR acted_on < ${months(now, p.leadsMonths)})`

export const RULES = {
  papers: { table: 'applications', words: 'closed applications whose papers and answers are due', where: (now, p) => sql`closed_at < ${months(now, p.tier1Months)} AND papers_deleted_at IS NULL` },
  // Only after tier 1, which is always due earlier: tier 1 then stays the one job that deletes papers, behind its own cap.
  cases: { table: 'applications', words: 'closed applications whose short record is due', where: (now, p) => sql`closed_at < ${months(now, p.tier2Months)} AND papers_deleted_at IS NOT NULL`, tonight: (now, p) => sql`closed_at < ${months(now, p.tier2Months)}` },
  // Un-actioned quotes count from the day they came in, answered ones from the answer (doc 07 4.3, D-146).
  quoteRequests: { table: 'quote_requests', words: 'quote requests', where: (now, p) => sql`${notKeptByCompany} AND ${oldQuote(now, p)}` },
  signups: { table: 'signups', words: 'sign-ups', where: (now, p) => sql`coalesce(confirmed_at, created_at) < ${months(now, p.leadsMonths)}` },
  warnings: { table: 'accounts', words: 'unused accounts to warn by email', where: (now, p) => sql`${unused(now, p)} AND dormant_warned_at IS NULL` },
  // `dormant_delete_after` is the date in the email that person got: a shorter waiting time set later does not shorten theirs.
  unusedAccounts: {
    table: 'accounts',
    words: 'unused accounts to delete',
    where: (now, p) => sql`${unused(now, p)} AND dormant_warned_at < ${days(now, p.dormantWarningDays)} AND (dormant_delete_after IS NULL OR dormant_delete_after < ${at(now)})`,
  },
  companies: { table: 'companies', words: 'companies without people', where: (now, p) => sql`empty_since < ${months(now, p.emptyCompanyMonths)} AND NOT ${companyInUse(now)}` },
  unconfirmed: { table: 'accounts', words: 'student accounts never confirmed', where: (now, p) => sql`kind = 'student' AND _verified = false AND created_at < ${days(now, p.unconfirmedAccountDays)}` },
  signinLog: { table: 'signin_log', words: 'lines of the sign-in log', where: (now, p) => sql`at < ${months(now, p.signinLogMonths)}` },
  // Every row left of a deleted student file (doc 07 4.7), together, as long after the delete as sign-ins are kept.
  fileLog: { table: 'document_access_log', words: 'log lines of deleted student files', where: (now, p) => sql`document_id IN (SELECT document_id FROM document_access_log WHERE action = 'delete' AND at < ${months(now, p.signinLogMonths)})` },
} satisfies Record<string, Rule>
export type Kind = keyof typeof RULES

// How many rows the next night deletes.
export const countDue = async (db: Db, kind: Kind, now: Date, p: Periods): Promise<number> => {
  const { table, where, tonight = where }: Rule = RULES[kind]
  return (await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE ${tonight(now, p)}`)).rows[0].n
}

// ---- The cap (doc 07 4.6 guard 3) ----

export type Found = { found: number; limit: number; rows: number }
export type Counts = Partial<Record<Kind, Found>>

const MOST_AT_ONCE = 50 // or a tenth of the table, whichever is larger
// `allowed`: the counts of a stopped run that an Admin confirmed. Then those numbers are the limit, not the cap.
export const found = (kind: Kind, n: number, rows: number, allowed?: Counts): Found => ({ found: n, rows, limit: allowed ? (allowed[kind]?.found ?? 0) : Math.max(MOST_AT_ONCE, rows / 10) })

// Carries numbers only: the message ends up in the job table and in an email. The limit is a tenth of the table, so it can
// be 101.2; words show it rounded down (a run of 101 passes, 102 stops), the comparison uses the exact one.
export class TooManyToDelete extends Error {
  override name = 'TooManyToDelete'
  constructor(public counts: Counts) {
    super(`Nothing was deleted: too many rows are due. ${inWords(counts).join('; ')}.`)
  }
}
export const inWords = (counts: Counts) =>
  Object.entries(counts).map(([kind, c]) => `${RULES[kind as Kind].words}: ${c.found} due, out of ${c.rows} (the limit is ${Math.floor(c.limit)})`)
export const holdToCap = (counts: Counts) => {
  if (Object.values(counts).some((c) => c.found > c.limit)) throw new TooManyToDelete(counts)
}

// The rows of one kind that are due now. A job works through this list and nothing else, so it can never delete more than
// the number that was compared with the cap.
export const listDue = async (db: Db, kind: Kind, now: Date, p: Periods, allowed?: Counts) => {
  const { table, where } = RULES[kind]
  const name = sql.identifier(table)
  const ids = (await db.execute<{ id: string }>(sql`SELECT id FROM ${name} WHERE ${where(now, p)} ORDER BY id`)).rows.map((r) => r.id)
  const { rows } = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${name}`)
  return { ids, counts: { [kind]: found(kind, ids.length, rows[0].n, allowed) } as Counts }
}
