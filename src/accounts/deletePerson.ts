import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import type { Payload } from 'payload'
import { freeBookings, tellFreed } from '../consultations/slots'
import { dropDocuments } from '../documents/files'
import { removeFiles, type FileKey } from '../documents/storage'
import { notKeptByCompany } from '../leads/data'

// The one way to delete a person (doc 07 7.2). A new table joins it in the order given there;
// test/security.deleteAccount.test.ts fails until it does.
// The row is locked first, so nothing new can be attached to it meanwhile. `hash`: only while this is still the stored
// password. `onlyIf`: only while this is true of the `accounts` row (the unused-accounts job). It is asked in a statement of its
// own after the lock: in the locking one, the person's applications would be read as they were before the wait.
// `log`: a row that must be there exactly when the delete is; written last, in the same transaction.
// Returns false when nothing was deleted.
export const deletePerson = async (payload: Payload, id: string, { hash = null, onlyIf, log }: { hash?: string | null; onlyIf?: SQL; log?: SQL } = {}): Promise<boolean> => {
  const done = await payload.db.drizzle.transaction(async (tx) => {
    const { rowCount } = await tx.execute(sql`SELECT id FROM accounts WHERE id = ${id} AND (${hash}::varchar IS NULL OR hash = ${hash}) FOR UPDATE`)
    if (!rowCount) return null
    if (onlyIf && !(await tx.execute(sql`SELECT 1 FROM accounts WHERE id = ${id} AND ${onlyIf}`)).rowCount) return null
    const bookings = await freeBookings(tx, id)
    // Sent applications stay as a short case record: closed, without answers and notes (D-142, D-148). Unsent ones go.
    // Locked first, so a status change that was just being saved is seen by the statements after it.
    const own = sql`SELECT id FROM applications WHERE student_id = ${id}`
    await tx.execute(sql`${own} ORDER BY id FOR UPDATE`)
    await tx.execute(sql`UPDATE application_events SET note = NULL WHERE note IS NOT NULL AND application_id IN (${own})`)
    await tx.execute(sql`
      WITH closed AS (
        UPDATE applications a SET status = 'withdrawn', closed_at = now(), outcome = 'withdrawn' FROM applications before
        WHERE a.id = before.id AND a.student_id = ${id} AND a.submitted_at IS NOT NULL AND a.closed_at IS NULL
        RETURNING a.id, before.status
      )
      INSERT INTO application_events (application_id, from_status, to_status, note, created_at) SELECT id, status, 'withdrawn', 'account deleted', clock_timestamp() FROM closed`)
    await tx.execute(sql`DELETE FROM application_events WHERE application_id IN (${own} AND submitted_at IS NULL)`)
    await tx.execute(sql`DELETE FROM applications WHERE student_id = ${id} AND submitted_at IS NULL`)
    await tx.execute(sql`UPDATE applications SET answers = NULL, updated_at = now() WHERE student_id = ${id}`)
    await tx.execute(sql`DELETE FROM saved_items WHERE account_id = ${id}`)
    await tx.execute(sql`DELETE FROM messages WHERE student_id = ${id}`)
    await tx.execute(sql`DELETE FROM signin_log WHERE account_id = ${id}`)
    // Deleting the account blanks it as main contact, so those companies are locked before the membership (the order in
    // src/companies/endpoints.ts): an admin may be removing this person at this moment.
    await tx.execute(sql`SELECT 1 FROM companies WHERE main_contact_account_id = ${id} ORDER BY id FOR UPDATE`)
    // Not refused for the last company admin (doc 07 7.1): Sales or Admin then invites a new one from the quote.
    await tx.execute(sql`DELETE FROM company_members WHERE account_id = ${id}`)
    // Step 6: papers go, with their log (one `delete` row each stays). Enrolment proof that IEC staff added to an
    // application stays to the tier-2 date (D-142). Proof the student uploaded is their paper and goes, as does proof with
    // no application left (its draft was just deleted), which nothing would ever reach.
    const files = await dropDocuments(tx, sql`student_id = ${id} AND (doc_type <> 'enrolment_proof' OR application_id IS NULL OR uploaded_by_user_id IS NULL)`)
    // Step 7: quotes and sign-ups with this address, only for a student who confirmed it, so that opening an account
    // with someone else's address cannot delete their sign-ups. Company accounts leave their quotes (D-153), and
    // so does a student for a quote that became a company someone joined.
    const address = sql`(SELECT lower(email) FROM accounts WHERE id = ${id} AND kind = 'student' AND _verified = true)`
    await tx.execute(sql`DELETE FROM quote_requests WHERE email = ${address} AND ${notKeptByCompany}`)
    await tx.execute(sql`DELETE FROM signups WHERE email = ${address}`)
    // Step 8: the log keeps no trace of who the student was. `student_id` alone (indexed) finds every line: a student
    // can act only on their own files, so each line they wrote as actor has them as its student too.
    await tx.execute(sql`UPDATE document_access_log SET actor_account_id = NULL, student_id = NULL WHERE student_id = ${id}`)
    await tx.execute(sql`DELETE FROM accounts WHERE id = ${id}`) // its sessions go with it
    if (log) await tx.execute(log)
    return { bookings, files }
  })
  if (!done) return false
  // Step 9, once it is certain: the Advisers, then the files.
  await tellFreed(payload, done.bookings)
  await removeFiles(payload, done.files as FileKey[])
  return true
}
