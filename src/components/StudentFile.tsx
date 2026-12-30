import { sql } from '@payloadcms/db-postgres'
import type { UIFieldServerProps } from 'payload'
import { isAdviser, isId } from '../consultations/endpoints'
import { documentsOn } from '../documents/storage'
import { DeleteFile } from './DeleteFile'

// On the page of a student's file, for Advisers and Admins: whose it is, who uploaded it, and its Delete button. The endpoint
// behind the button asks again who presses it.
type Row = { file: string | null; student: string | null; name: string | null; email: string | null; staff: string | null; by_staff: boolean }
export const StudentFile = async ({ id, req }: UIFieldServerProps) => {
  if (!isId(id) || !(await isAdviser(req))) return null
  const { rows } = await req.payload.db.drizzle.execute<Row>(sql`
    SELECT d.original_name AS file, a.id AS student, a.name, a.email, u.name AS staff, d.uploaded_by_user_id IS NOT NULL AS by_staff
    FROM student_documents d LEFT JOIN accounts a ON a.id = d.student_id LEFT JOIN users u ON u.id = d.uploaded_by_user_id WHERE d.id = ${id}`)
  if (!rows[0]) return null
  const { file, student, name, email, staff, by_staff } = rows[0]
  return (
    <section className="field-type">
      <p>
        Student: {student ? `${name}, ${email}` : 'the account was deleted'}
        <br />
        Uploaded by: {by_staff ? `${staff ?? 'Staff'} (IEC)` : 'the student'}
      </p>
      {documentsOn && <DeleteFile id={id} file={file ?? 'this file'} name={name ?? 'a deleted account'} student={student ?? ''} />}
    </section>
  )
}
