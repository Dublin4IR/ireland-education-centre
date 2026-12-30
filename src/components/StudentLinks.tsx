import { sql } from '@payloadcms/db-postgres'
import type { UIFieldServerProps } from 'payload'
import { isAdviser, isId } from '../consultations/endpoints'

// From an application to everything else about its student, for Advisers and Admins. `data` can come from the browser, so the row
// is read here. Nothing once the account is deleted: its messages, files and bookings went with it.
export const StudentLinks = async ({ id, req }: UIFieldServerProps) => {
  if (!isId(id) || !(await isAdviser(req))) return null
  const { rows } = await req.payload.db.drizzle.execute<{ student: string | null }>(sql`SELECT student_id AS student FROM applications WHERE id = ${id}`)
  const student = rows[0]?.student
  if (!student) return null
  const list = '/admin/collections'
  return (
    <nav className="field-type" aria-label="More about this student" style={{ marginBottom: '1.5em' }}>
      <a href={`${list}/messages?student=${student}`}>Message this student</a>
      {' | '}
      <a href={`${list}/student-documents?where[or][0][and][0][application][equals]=${id}`}>Files of this application</a>
      {' | '}
      <a href={`${list}/consultation-slots?student=${student}`}>Consultations of this student</a>
    </nav>
  )
}
