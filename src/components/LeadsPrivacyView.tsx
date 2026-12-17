import type { AdminViewServerProps } from 'payload'
import { Gutter } from '@payloadcms/ui'
import { DefaultTemplate } from '@payloadcms/next/templates'
import { hasRole } from '../access'
import { canUsePrivacyTool } from '../leads/rules'
import { LeadsPrivacyForm } from './LeadsPrivacyForm'

// The privacy tool for people with no account: someone who only sent a quote request or signed up and now asks to see or
// delete what we hold (T1-22). Admin with 2-step only. A custom view skips the access rules, so it asks for itself, and the
// endpoint behind it asks again. M11 builds the screen for people with accounts.
export async function LeadsPrivacyView({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, permissions, locale, visibleEntities } = initPageResult
  return (
    <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
      <Gutter>
        <h1>Privacy requests: quotes and sign-ups</h1>
        {canUsePrivacyTool(req.user) ? <LeadsPrivacyForm /> : <p>You do not have access to this page.</p>}
      </Gutter>
    </DefaultTemplate>
  )
}

export function LeadsPrivacyLink({ user }: { user?: { role?: string } | null }) {
  return hasRole(user as never, 'admin') ? <a href="/admin/leads-privacy">Privacy requests (leads)</a> : null
}
