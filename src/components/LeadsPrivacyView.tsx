import type { AdminViewServerProps } from 'payload'
import { Gutter } from '@payloadcms/ui'
import { DefaultTemplate } from '@payloadcms/next/templates'
import { hasRole } from '../access'
import { canUsePrivacyTool } from '../leads/rules'
import { LeadsPrivacyForm } from './LeadsPrivacyForm'

// The one privacy screen (T1-22): what is held for one address, an export, and a delete, with or without an account. Admin
// with 2-step only. A custom view skips the access rules, so it asks for itself, and the endpoints behind it ask again.
export async function LeadsPrivacyView({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { req, permissions, locale, visibleEntities } = initPageResult
  return (
    <DefaultTemplate i18n={req.i18n} locale={locale} params={params} payload={req.payload} permissions={permissions} searchParams={searchParams} user={req.user ?? undefined} visibleEntities={visibleEntities}>
      <Gutter>
        <h1>Privacy requests</h1>
        {canUsePrivacyTool(req.user) ? <LeadsPrivacyForm /> : <p>You do not have access to this page.</p>}
      </Gutter>
    </DefaultTemplate>
  )
}

export function LeadsPrivacyLink({ user }: { user?: { role?: string } | null }) {
  return hasRole(user as never, 'admin') ? <a href="/admin/leads-privacy">Privacy requests</a> : null
}
