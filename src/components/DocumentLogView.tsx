import type { AdminViewServerProps } from 'payload'
import { Gutter } from '@payloadcms/ui'
import { DefaultTemplate } from '@payloadcms/next/templates'
import { hasRole } from '../access'
import { badFilter, canReadLog, LOG_ROWS, logChoices, readLog, studentByEmail } from '../documents/log'
import { askLogin } from '../staff/askLogin'

const when = new Intl.DateTimeFormat('en-IE', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Europe/Dublin' })
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''
const ACTION = { view: 'Opened', upload: 'Uploaded', delete: 'Deleted' }

// The document access log (D-132): Admin with 2-step only. A custom view skips the access rules, so it asks for itself.
// A plain GET form, so a filter is a link that can be kept.
export async function DocumentLogView(props: AdminViewServerProps) {
  askLogin(props, '/admin/document-log')
  const { initPageResult, params, searchParams = {} } = props
  const { req, permissions, locale, visibleEntities } = initPageResult
  const allowed = canReadLog(req.user)
  const [email, staff, from, to] = ['studentEmail', 'staff', 'from', 'to'].map((k) => one(searchParams[k] as string | string[] | undefined))
  const student = allowed && email ? await studentByEmail(req.payload, email) : undefined
  const invalid = badFilter({ staff, from, to })
  const rows = allowed && !invalid && !(email && !student) ? await readLog(req.payload, { student, staff, from, to }) : []
  const people = allowed ? await logChoices(req.payload) : []
  return (
    <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
      <Gutter>
        <h1>Document access log</h1>
        {!allowed ? (
          <p>You do not have access to this page.</p>
        ) : (
          <>
            <p>Every upload, opening and deletion of a student&apos;s file, newest first ({LOG_ROWS} at most). Times and days are Irish time. Once a file is deleted, its name and the student&apos;s own lines are gone; what staff did stays for the sign-in log period.</p>
            <form method="get">
              <p>
                <label htmlFor="studentEmail">Student email</label> <input id="studentEmail" name="studentEmail" type="email" defaultValue={email} />{' '}
                <label htmlFor="staff">Staff member</label>{' '}
                <select id="staff" name="staff" defaultValue={staff}>
                  <option value="">Anyone</option>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.email})
                    </option>
                  ))}
                </select>{' '}
                <label htmlFor="from">From</label> <input id="from" name="from" type="date" defaultValue={from} /> <label htmlFor="to">To</label>{' '}
                <input id="to" name="to" type="date" defaultValue={to} /> <button type="submit">Show</button> <a href="/admin/document-log">Clear</a>
              </p>
            </form>
            {invalid ? <p role="status">Invalid filter: choose a staff member from the list and dates from the calendar.</p> : null}
            {email && !student ? <p role="status">No student account has this email address.</p> : null}
            {rows.length === 0 ? (
              <p>Nothing found.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">What</th>
                    <th scope="col">Who</th>
                    <th scope="col">Student</th>
                    <th scope="col">File</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i}>
                      <td>{when.format(new Date(r.at))}</td>
                      <td>{ACTION[r.action]}</td>
                      <td>{r.staff_name ?? (r.by_student ? 'The student' : 'Nobody known (account or staff gone, or the system)')}</td>
                      <td>{r.student_email ? `${r.student_name} (${r.student_email})` : 'Account deleted'}</td>
                      <td>{r.original_name ? `${r.original_name} (${r.doc_type?.replaceAll('_', ' ')})` : 'The file was deleted'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </Gutter>
    </DefaultTemplate>
  )
}

export function DocumentLogLink({ user }: { user?: { role?: string } | null }) {
  return hasRole(user as never, 'admin') ? <a href="/admin/document-log">Document access log</a> : null
}
