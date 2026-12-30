import type { AdminViewServerProps } from 'payload'
import { Gutter } from '@payloadcms/ui'
import { DefaultTemplate } from '@payloadcms/next/templates'
import { hasRole } from '../access'
import { canReadLog } from '../documents/log'
import { CHANGES, readSignIns, readStaffChanges, SIGN_INS, STAFF_CHANGES } from '../signInLogRead'
import { askLogin } from '../staff/askLogin'

const when = new Intl.DateTimeFormat('en-IE', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Europe/Dublin' })

function Table({ label, head, rows }: { label: string; head: string[]; rows: string[][] }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} style={{ overflowX: 'auto' }}>
      <table>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, i) => (
            <tr key={i}>
              {cells.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// The sign-in log: Admin with 2-step only. A custom view skips the access rules, so it asks for itself.
// A plain GET form, so the filter is a link that can be kept.
export async function SignInLogView(props: AdminViewServerProps) {
  askLogin(props, '/admin/sign-in-log')
  const { initPageResult, params, searchParams = {} } = props
  const { req, permissions, locale, visibleEntities } = initPageResult
  const allowed = canReadLog(req.user)
  const wrongOnly = [searchParams.wrong].flat()[0] === '1'
  const signIns = allowed ? await readSignIns(req.payload, wrongOnly) : []
  const changes = allowed ? await readStaffChanges(req.payload) : []
  return (
    <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
      <Gutter>
        <h1>Sign-in log</h1>
        {!allowed ? (
          <p>You do not have access to this page.</p>
        ) : (
          <>
            <p>All times are Irish time (Dublin).</p>
            <h2>Sign-ins</h2>
            <p>The newest {SIGN_INS}, newest first. Right means that the password was right; for staff the 2-step code comes after it. An address that nobody has is not kept.</p>
            <p>Two things to know: while a login is locked, a right password is listed as wrong too. Wrong 2-step codes are not listed.</p>
            <form method="get">
              <p>
                <input id="wrong" name="wrong" type="checkbox" value="1" defaultChecked={wrongOnly} /> <label htmlFor="wrong">Wrong only</label> <button type="submit">Show</button>
              </p>
            </form>
            {signIns.length ? (
              <Table label="Sign-ins" head={['When', 'Who', 'Password']} rows={signIns.map((r) => [when.format(new Date(r.at)), r.who, r.success ? 'Right' : 'Wrong'])} />
            ) : (
              <p>{wrongOnly ? 'No wrong sign-ins.' : 'No sign-ins yet.'}</p>
            )}
            <h2>Changes to staff logins</h2>
            <p>What an Admin did to the login of a colleague. The newest {STAFF_CHANGES}, newest first.</p>
            {changes.length ? (
              <Table label="Changes to staff logins" head={['When', 'Whose login', 'By', 'What']} rows={changes.map((r) => [when.format(new Date(r.at)), r.whose, r.by, CHANGES[r.action] ?? r.action])} />
            ) : (
              <p>No changes yet.</p>
            )}
          </>
        )}
      </Gutter>
    </DefaultTemplate>
  )
}

export function SignInLogLink({ user }: { user?: { role?: string } | null }) {
  return hasRole(user as never, 'admin') ? <a href="/admin/sign-in-log">Sign-in log</a> : null
}
