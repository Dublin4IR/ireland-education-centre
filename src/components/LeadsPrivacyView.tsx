import type { AdminViewServerProps } from 'payload'
import { Gutter } from '@payloadcms/ui'
import { DefaultTemplate } from '@payloadcms/next/templates'
import { hasRole } from '../access'
import { privacyLogOf, type PrivacyLogRow } from '../leads/data'
import { canUsePrivacyTool } from '../leads/rules'
import { askLogin } from '../staff/askLogin'
import { LeadsPrivacyForm } from './LeadsPrivacyForm'

const when = new Intl.DateTimeFormat('en-IE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Dublin' })
const what = ({ action, format, counts }: PrivacyLogRow) =>
  action === 'export' ? `Exported as ${format?.toUpperCase()}` : counts ? `Deleted ${counts.quoteRequests} quote request(s) and ${counts.signups} sign-up(s) only` : 'Deleted the account'

// The one privacy screen (T1-22): what is held for one address, an export, and a delete, with or without an account. Admin
// with 2-step only. A custom view skips the access rules, so it asks for itself, and the endpoints behind it ask again.
export async function LeadsPrivacyView(props: AdminViewServerProps) {
  askLogin(props, '/admin/leads-privacy')
  const { initPageResult, params, searchParams } = props
  const { req, permissions, locale, visibleEntities } = initPageResult
  const allowed = canUsePrivacyTool(req.user)
  const log = allowed ? await privacyLogOf(req.payload.db.drizzle) : []
  return (
    <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
      <Gutter>
        <h1>Privacy requests</h1>
        {!allowed ? (
          <p>You do not have access to this page.</p>
        ) : (
          <>
            <LeadsPrivacyForm />
            <h2>Exports and deletions</h2>
            <p>The newest 50. Nobody can change or delete a line. Times are Irish time.</p>
            {log.length === 0 ? (
              <p>None yet.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Request reference</th>
                    <th scope="col">What</th>
                    <th scope="col">Who</th>
                    <th scope="col">Account id</th>
                  </tr>
                </thead>
                <tbody>
                  {log.map((r) => (
                    <tr key={r.id}>
                      <td>{when.format(new Date(r.at))}</td>
                      <td>{r.reference}</td>
                      <td>{what(r)}</td>
                      <td>{r.by ?? 'Someone who left'}</td>
                      <td>{r.account_id ?? 'No account'}</td>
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

export function LeadsPrivacyLink({ user }: { user?: { role?: string } | null }) {
  return hasRole(user as never, 'admin') ? <a href="/admin/leads-privacy">Privacy requests</a> : null
}
