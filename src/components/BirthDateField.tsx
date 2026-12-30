import { sql } from '@payloadcms/db-postgres'
import type { UIFieldServerProps } from 'payload'
import { hasRole } from '../access'
import { dayInLetters } from '../accounts/rules'
import { isAdviser, isId } from '../consultations/endpoints'
import { CorrectBirthDate } from './CorrectBirthDate'

// The student's date of birth on the page of an application, once it was sent, for Advisers and Admins (B3). `data` can come from the
// browser, so the row is read here, by its id.
export const BirthDateField = async ({ id, req }: UIFieldServerProps) => {
  if (!isId(id) || !(await isAdviser(req))) return null
  const { rows } = await req.payload.db.drizzle.execute<{ sent: boolean; day: string | null }>(sql`
    SELECT p.submitted_at IS NOT NULL AS sent, CASE WHEN p.submitted_at IS NOT NULL THEN to_char(a.date_of_birth AT TIME ZONE 'UTC', 'YYYY-MM-DD') END AS day
    FROM applications p JOIN accounts a ON a.id = p.student_id WHERE p.id = ${id}`)
  if (rows[0] && !rows[0].sent) {
    return (
      <section className="field-type">
        <h3>Date of birth</h3>
        <p>The date of birth shows here once the student has sent the application.</p>
      </section>
    )
  }
  const day = rows[0]?.day
  if (!day) return null
  return (
    <section className="field-type">
      <h3>Date of birth</h3>
      <p>Check it against the passport.</p>
      {hasRole(req.user, 'admin') ? <CorrectBirthDate id={id} day={day} /> : <p>{dayInLetters(day)}</p>}
    </section>
  )
}
