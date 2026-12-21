import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import type { Payload } from 'payload'
import { deletePerson } from '../accounts/deletePerson'
import { emails } from '../accounts/emails'
import { lockCompany } from '../companies/endpoints'
import type { Db } from '../consultations/slots'
import { dropDocuments } from '../documents/files'
import { removeFiles } from '../documents/storage'
import { companyInUse, holdToCap, listDue, RULES, unused, type Counts, type Periods } from './due'

// The deletion jobs of doc 07 section 7 (T1-34). There is no undo and no backup, so each: lists what is due and compares it
// with the cap first, takes one row at a time in its own transaction, locks it, and asks again in a new statement whether it
// is still due. In the same statement as the lock, other tables would be read as they were before the wait.
// Plain SQL: a status change through Payload calls `after`, which throws outside a request.
// `allowed`: the counts of a stopped run an Admin confirmed (stopped.ts).

const periodsOf = (payload: Payload) => payload.findGlobal({ slug: 'retention-settings' }) as Promise<Periods>

// Every row of the list by itself: one that fails is undone whole and the rest go on. `work` answers false when the row was
// not due any more. Logs the kind of error only: the full one can carry personal data.
const each = async (payload: Payload, ids: string[], work: (id: string) => Promise<boolean>) => {
  const count = { done: 0, failed: 0 }
  for (const id of ids) {
    try {
      if (await work(id)) count.done++
    } catch (err) {
      count.failed++
      payload.logger.error({ msg: 'a clean-up could not finish one row; the others go on', kind: err instanceof Error ? err.name : 'unknown' })
    }
  }
  return count
}
// Makes the job fail, so Vercel shows it. The next night tries those rows again.
const report = (...counts: { done: number; failed: number }[]) => {
  const failed = counts.reduce((sum, c) => sum + c.failed, 0)
  if (failed) throw new Error(`${failed} row(s) could not be cleaned up and were left whole. The other ${counts.reduce((sum, c) => sum + c.done, 0)} are done.`)
}

// The account first, then the application, as everywhere. An Admin may be opening it again at this moment (D-205): then
// the lock waits, and `closed_at` is read after it.
const lockIfDue = async (tx: Db, id: string, due: SQL) => {
  await tx.execute(sql`SELECT 1 FROM accounts WHERE id = (SELECT student_id FROM applications WHERE id = ${id}) FOR UPDATE`)
  await tx.execute(sql`SELECT 1 FROM applications WHERE id = ${id} FOR UPDATE`)
  return Boolean((await tx.execute(sql`SELECT 1 FROM applications WHERE id = ${id} AND ${due}`)).rowCount)
}

// Tier 1 (D-127): papers, answers and notes. Enrolment proof, the dates and the short record stay until tier 2.
export const deleteOldPapers = async (payload: Payload, now = new Date(), allowed?: Counts) => {
  const p = await periodsOf(payload)
  const { ids, counts } = await listDue(payload.db.drizzle, 'papers', now, p, allowed)
  holdToCap(counts)
  const papers = await each(payload, ids, async (id) => {
    const files = await payload.db.drizzle.transaction(async (tx) => {
      if (!(await lockIfDue(tx, id, RULES.papers.where(now, p)))) return null
      const files = await dropDocuments(tx, sql`application_id = ${id} AND doc_type <> 'enrolment_proof'`)
      // "account deleted" is our own note, not personal, and says why the case ended (doc 07 4.5).
      await tx.execute(sql`UPDATE application_events SET note = NULL WHERE application_id = ${id} AND note <> 'account deleted'`)
      await tx.execute(sql`UPDATE applications SET answers = NULL, papers_deleted_at = ${now.toISOString()}, updated_at = now() WHERE id = ${id}`)
      return files
    })
    if (files) await removeFiles(payload, files) // only once it is certain; the nightly orphan job catches a failed one
    return files !== null
  })
  report(papers)
  return { papers: papers.done }
}

// Tier 2 (D-141): everything left of the case, also when the account went long ago.
export const deleteOldCases = async (payload: Payload, now = new Date(), allowed?: Counts) => {
  const p = await periodsOf(payload)
  const { ids, counts } = await listDue(payload.db.drizzle, 'cases', now, p, allowed)
  holdToCap(counts)
  const cases = await each(payload, ids, async (id) => {
    const files = await payload.db.drizzle.transaction(async (tx) => {
      if (!(await lockIfDue(tx, id, RULES.cases.where(now, p)))) return null
      // All of its files: tier 1 left only enrolment proof, and without the application nothing would ever find another one.
      const files = await dropDocuments(tx, sql`application_id = ${id}`)
      await tx.execute(sql`DELETE FROM application_events WHERE application_id = ${id}`)
      await tx.execute(sql`DELETE FROM applications WHERE id = ${id}`)
      return files
    })
    if (files) await removeFiles(payload, files)
    return files !== null
  })
  report(cases)
  return { cases: cases.done }
}

// Accounts nobody uses (D-151, D-153): a warning first, then the ordinary person delete.
// Without an email adapter Payload's sendEmail writes a log line and answers as if it was sent (its console adapter), so
// then nobody is warned and nobody is deleted.
export const deleteUnusedAccounts = async (payload: Payload, now = new Date(), allowed?: Counts) => {
  if (payload.email.name === 'console') {
    payload.logger.warn('unused-accounts: no email adapter is set, so nobody was warned and nobody was deleted')
    return { warnings: 0, unusedAccounts: 0 }
  }
  const db = payload.db.drizzle
  const p = await periodsOf(payload)
  // A warning counts only while the account stays unused: after an application was opened again, or a longer period, the
  // person is warned afresh rather than deleted on an old email.
  await db.execute(sql`UPDATE accounts SET dormant_warned_at = NULL, dormant_delete_after = NULL WHERE dormant_warned_at IS NOT NULL AND (${unused(now, p)}) IS NOT TRUE`)
  const remove = await listDue(db, 'unusedAccounts', now, p, allowed)
  const warn = await listDue(db, 'warnings', now, p, allowed)
  holdToCap({ ...warn.counts, ...remove.counts })

  const unusedAccounts = await each(payload, remove.ids, (id) => deletePerson(payload, id, { onlyIf: RULES.unusedAccounts.where(now, p) }))
  const until = new Date(now.getTime() + p.dormantWarningDays * 86_400_000)
  const due = RULES.warnings.where(now, p)
  // Of two runs at once, one warns this person: the lock lasts until the commit, so the other either skips them or reads that
  // they were warned. Not a lock on the account itself, which would make their sign-in wait for the email.
  const warnings = await each(payload, warn.ids, (id) =>
    db.transaction(async (tx) => {
      const { rows: lock } = await tx.execute<{ mine: boolean }>(sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${`unused-account-warning ${id}`}, 0)) AS mine`)
      if (!lock[0].mine) return false
      const { rows } = await tx.execute<{ name: string; email: string }>(sql`SELECT name, email FROM accounts WHERE id = ${id} AND ${due}`)
      if (!rows[0]) return false // signed in meanwhile
      await payload.sendEmail({ to: rows[0].email, ...emails.unusedAccount(rows[0].name, until) })
      // Only now that it was sent, and not if they signed in while it was.
      const { rowCount } = await tx.execute(sql`UPDATE accounts SET dormant_warned_at = ${now.toISOString()}, dormant_delete_after = ${until.toISOString()} WHERE id = ${id} AND ${due}`)
      return Boolean(rowCount)
    }),
  )
  report(unusedAccounts, warnings)
  return { warnings: warnings.done, unusedAccounts: unusedAccounts.done }
}

// A company with nobody in it and no open invite. The job itself notes since when, so no other code has to.
// ponytail: someone who joins and leaves between two nightly runs does not restart the clock.
export const deleteEmptyCompanies = async (payload: Payload, now = new Date(), allowed?: Counts) => {
  const db = payload.db.drizzle
  const p = await periodsOf(payload)
  await db.execute(sql`
    UPDATE companies SET empty_since = CASE WHEN empty_since IS NULL THEN ${now.toISOString()}::timestamptz END
    WHERE ${companyInUse(now)} = (empty_since IS NOT NULL)`)
  const { ids, counts } = await listDue(db, 'companies', now, p, allowed)
  holdToCap(counts)
  const companies = await each(payload, ids, (id) =>
    db.transaction(async (tx) => {
      // The quotes first: an invite from a quote locks the quote, then needs the company. The other order can lock both up.
      await tx.execute(sql`SELECT 1 FROM quote_requests WHERE company_id = ${id} ORDER BY id FOR UPDATE`)
      await lockCompany(tx, id)
      if (!(await tx.execute(sql`SELECT 1 FROM companies WHERE id = ${id} AND ${RULES.companies.where(now, p)}`)).rowCount) return false
      await tx.execute(sql`DELETE FROM company_members WHERE company_id = ${id} AND account_id IS NULL`) // ended invites
      // The database blanks `quote_requests.company_id`: a quote stays and follows the leads rule like any other.
      // Asked once more: deleting the ended invites waits for anyone who was joining by one just before it ended.
      return Boolean((await tx.execute(sql`DELETE FROM companies WHERE id = ${id} AND NOT ${companyInUse(now)}`)).rowCount)
    }),
  )
  report(companies)
  return { companies: companies.done }
}
