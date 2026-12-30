import type { AdminViewServerProps } from 'payload'
import { Gutter } from '@payloadcms/ui'
import { DefaultTemplate } from '@payloadcms/next/templates'
import { hasRole } from '../access'
import { inWords } from '../jobs/due'
import { canConfirmRuns, CLEAN_UPS, stoppedRunsOf } from '../jobs/stopped'
import { askLogin } from '../staff/askLogin'
import { ActionForm } from './ActionForm'

const when = new Intl.DateTimeFormat('en-IE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Dublin' })

// Nightly clean-ups that stopped because far more than usual was due (doc 07 4.6 guard 3). Admin with 2-step only. A custom
// view skips the access rules, so it asks for itself, and the endpoint behind the form asks again.
export async function StoppedRunsView(props: AdminViewServerProps) {
  askLogin(props, '/admin/stopped-runs')
  const { initPageResult, params, searchParams } = props
  const { req, permissions, locale, visibleEntities } = initPageResult
  const allowed = canConfirmRuns(req.user)
  const runs = allowed ? await stoppedRunsOf(req.payload.db.drizzle) : []
  const waiting = runs.filter((r) => !r.confirmed_at)
  const confirmed = runs.filter((r) => r.confirmed_at)
  return (
    <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
      <Gutter>
        <h1>Stopped clean-ups</h1>
        {!allowed ? (
          <p>You do not have access to this page.</p>
        ) : (
          <>
            <p>
              A nightly clean-up stops, and deletes nothing, when far more than usual is due. Check the period in the <a href="/admin/globals/retention-settings">retention settings</a> first. If the run is right, type its number to allow it once. It starts at once, never deletes more than that number, and cannot be undone. Times are Irish time.
            </p>
            {waiting.length === 0 ? <p>No clean-up is waiting.</p> : null}
            {waiting.map((r) => {
              const { title } = CLEAN_UPS[r.job]
              return (
                <section key={r.id} aria-labelledby={`run-${r.id}`}>
                  <h2 id={`run-${r.id}`}>{title}</h2>
                  <p>Stopped {when.format(new Date(r.at))}. Nothing was deleted.</p>
                  <ul>
                    {inWords(r.counts).map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  <ActionForm path="/stopped-runs/confirm" button="Allow this run once" about={title} fixed={{ run: String(r.id) }}>
                    <p>
                      <label htmlFor={`number-${r.id}`}>
                        Type <strong>{r.total}</strong> to allow it
                      </label>{' '}
                      <input id={`number-${r.id}`} name="number" type="text" inputMode="numeric" pattern="[0-9]+" required autoComplete="off" />
                    </p>
                  </ActionForm>
                </section>
              )
            })}
            {confirmed.length > 0 && (
              <>
                <h2>Allowed before</h2>
                <ul>
                  {confirmed.map((r) => (
                    <li key={r.id}>
                      {CLEAN_UPS[r.job].title}, {r.total}: allowed by {r.confirmed_by ?? 'someone who left'} on {when.format(new Date(r.confirmed_at!))}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </Gutter>
    </DefaultTemplate>
  )
}

export function StoppedRunsLink({ user }: { user?: { role?: string } | null }) {
  return hasRole(user as never, 'admin') ? <a href="/admin/stopped-runs">Stopped clean-ups</a> : null
}
