import type { AdminViewServerProps } from 'payload'
import { Gutter } from '@payloadcms/ui'
import { DefaultTemplate } from '@payloadcms/next/templates'
import { hasRole } from '../access'
import { readable } from '../facts/words'
import { leadCounts } from '../leads/data'
import { canSeeCounts, COUNT_ROLES } from '../leads/rules'
import { askLogin } from '../staff/askLogin'

// The counts screen (T1-21): numbers only, no names and no money. Admin, Adviser, Editor and Sales, with 2-step passed.
// A custom view skips the access rules, so it asks for itself.
export async function CountsView(props: AdminViewServerProps) {
  askLogin(props, '/admin/counts')
  const { initPageResult, params, searchParams } = props
  const { req, permissions, locale, visibleEntities } = initPageResult
  const counts = canSeeCounts(req.user) ? await leadCounts(req.payload) : null
  return (
    <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
      <Gutter>
        <h1>Counts</h1>
        {!counts ? (
          <p>You do not have access to this page.</p>
        ) : (
          <>
            <h2>Quote requests by status</h2>
            <ul>
              {Object.entries(counts.quotesByStatus).map(([status, n]) => (
                <li key={status}>
                  {readable(status)}: {n}
                </li>
              ))}
            </ul>
            <h2>News sign-ups by list</h2>
            <ul>
              {Object.entries(counts.signupsByPillar).map(([pillar, { total, confirmed }]) => (
                <li key={pillar}>
                  Pillar {pillar}: {total} ({confirmed} confirmed)
                </li>
              ))}
            </ul>
            <h2>Clicks on short links by kind</h2>
            <ul>
              {Object.entries(counts.clicksByKind).map(([kind, { total, last30Days }]) => (
                <li key={kind}>
                  {readable(kind)}: {total} ({last30Days} in the last 30 days)
                </li>
              ))}
            </ul>
            <h2>Accounts</h2>
            <ul>
              <li>Students: {counts.accountsByKind.student}</li>
              <li>Company people: {counts.accountsByKind.company}</li>
            </ul>
            <h2>Applications by status</h2>
            <ul>
              {Object.entries(counts.applicationsByStatus).map(([status, n]) => (
                <li key={status}>
                  {readable(status)}: {n}
                </li>
              ))}
            </ul>
          </>
        )}
      </Gutter>
    </DefaultTemplate>
  )
}

// A link in the side menu, for the roles that may open it.
export function CountsLink({ user }: { user?: { role?: string } | null }) {
  return hasRole(user as never, ...COUNT_ROLES) ? <a href="/admin/counts">Counts</a> : null
}
