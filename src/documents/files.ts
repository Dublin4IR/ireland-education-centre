import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import { bigint, check, index, pgTable, timestamp, uuid, varchar } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { requireTx } from '../db/tables'
import type { FileKey } from './storage'

type Tx = Pick<Awaited<ReturnType<typeof requireTx>>, 'execute'>
export type Actor = { user?: string | null; account?: string | null }

// Doc 07 4.7, plus `student_id`: the Admin screen filters by student (owner, 18 Dec 2026), also once a file is gone.
// No foreign keys: the delete routines clear it. A student's rows are kept as long as the document. The rows
// of staff and the `delete` row stay for `signin_log_months` after the delete (`fileLog` in src/jobs/due.ts).
export const accessLog = pgTable(
  'document_access_log',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    documentId: uuid('document_id').notNull(),
    studentId: uuid('student_id'),
    actorUserId: uuid('actor_user_id'),
    actorAccountId: uuid('actor_account_id'),
    action: varchar('action').notNull(),
    at: timestamp('at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    index('document_access_log_document_id_idx').on(t.documentId),
    index('document_access_log_at_idx').on(t.at),
    index('document_access_log_student_id_at_idx').on(t.studentId, t.at),
    index('document_access_log_actor_user_id_at_idx').on(t.actorUserId, t.at),
    check('document_access_log_action_check', sql`${t.action} IN ('view', 'upload', 'delete')`),
    check('document_access_log_one_actor_check', sql`num_nonnulls(${t.actorUserId}, ${t.actorAccountId}) <= 1`),
  ],
)

export const logAccess = (tx: Tx, e: { document: string; student: string | null; action: 'view' | 'upload'; actor: Actor }) =>
  tx.execute(sql`
    INSERT INTO document_access_log (document_id, student_id, actor_user_id, actor_account_id, action)
    VALUES (${e.document}, ${e.student}, ${e.actor.user ?? null}, ${e.actor.account ?? null}, ${e.action})`)

// Deletes the rows and their log, with one `delete` row each (doc 07 4.7). What staff did stays: an Adviser can delete a
// file, and must not take the proof of having opened it along. Returns the S3 keys, to remove after commit.
export const dropDocuments = async (tx: Tx, where: SQL, actor: Actor = {}): Promise<FileKey[]> => {
  const { rows } = await tx.execute<FileKey>(sql`
    WITH gone AS (DELETE FROM student_documents WHERE ${where} RETURNING id, student_id, prefix, _objectkey, filename),
    old AS (DELETE FROM document_access_log WHERE document_id IN (SELECT id FROM gone) AND actor_user_id IS NULL),
    kept AS (
      INSERT INTO document_access_log (document_id, student_id, actor_user_id, actor_account_id, action)
      SELECT id, student_id, ${actor.user ?? null}::uuid, ${actor.account ?? null}::uuid, 'delete' FROM gone
    )
    SELECT prefix, _objectkey, filename FROM gone`)
  return rows
}
