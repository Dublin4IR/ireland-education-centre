import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import type { Payload } from 'payload'
import { hasRole } from '../access'
import { UUID } from '../collections/SavedItems'

// The Admin's screen of the document access log (D-132): who uploaded, opened or deleted which student's file, and when.

export const LOG_ROWS = 200 // the newest; a narrower filter shows older ones
export const canReadLog = (user: unknown): boolean => hasRole(user as never, 'admin') && (user as { _strategy?: string })._strategy === 'totp'

export type LogFilter = { student?: string; staff?: string; from?: string; to?: string }
export type LogRow = {
  at: string
  action: 'view' | 'upload' | 'delete'
  student_name: string | null
  student_email: string | null
  staff_name: string | null
  by_student: boolean
  original_name: string | null // null once the file is deleted
  doc_type: string | null
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
// Days are Irish days. Anything that is not an id or a date is left out, never passed on.
const irishDay = (day: string) => sql`((${day}::date)::timestamp AT TIME ZONE 'Europe/Dublin')`

// A filter given but not an id or a date. The screen says so rather than show everything.
export const badFilter = (f: LogFilter) =>
  Boolean((f.student && !UUID.test(f.student)) || (f.staff && !UUID.test(f.staff)) || (f.from && !DAY.test(f.from)) || (f.to && !DAY.test(f.to)))

export const readLog = async (payload: Payload, f: LogFilter, db = payload.db.drizzle): Promise<LogRow[]> => {
  if (badFilter(f)) return []
  const where: SQL[] = []
  if (f.student && UUID.test(f.student)) where.push(sql`l.student_id = ${f.student}`)
  if (f.staff && UUID.test(f.staff)) where.push(sql`l.actor_user_id = ${f.staff}`)
  if (f.from && DAY.test(f.from)) where.push(sql`l.at >= ${irishDay(f.from)}`)
  if (f.to && DAY.test(f.to)) where.push(sql`l.at < ${irishDay(f.to)} + interval '1 day'`)
  const { rows } = await db.execute<LogRow>(sql`
    SELECT l.at, l.action, s.name AS student_name, s.email AS student_email, u.name AS staff_name,
      l.actor_account_id IS NOT NULL AS by_student, d.original_name, d.doc_type
    FROM document_access_log l
    LEFT JOIN accounts s ON s.id = l.student_id
    LEFT JOIN users u ON u.id = l.actor_user_id
    LEFT JOIN student_documents d ON d.id = l.document_id
    ${where.length ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``}
    ORDER BY l.at DESC LIMIT ${LOG_ROWS}`) // by the index on `at`; a second key made Postgres sort thousands of lines
  return rows
}

// For the two drop-downs: the staff who may open documents, and the student by email.
export const logChoices = async (payload: Payload) => {
  const { rows } = await payload.db.drizzle.execute<{ id: string; name: string; email: string }>(sql`SELECT id, name, email FROM users WHERE role IN ('admin', 'adviser') ORDER BY name, email`)
  return rows
}
export const studentByEmail = async (payload: Payload, email: string) => {
  const { rows } = await payload.db.drizzle.execute<{ id: string }>(sql`SELECT id FROM accounts WHERE email = ${email.trim().toLowerCase()} AND kind = 'student'`)
  return rows[0]?.id
}
