'use client'

import { Button, toast, useConfig, useDocumentInfo } from '@payloadcms/ui'

// Shown to Admins on another person's page (the condition is in src/collections/Users.ts; the server checks again).
export const ResetTotpButton = () => {
  const { id } = useDocumentInfo()
  const { config } = useConfig()
  const reset = async () => {
    if (!window.confirm('Reset 2-step login for this person? They are signed out and must set up a new phone.')) return
    const res = await fetch(`${config.routes.api}/users/${id}/reset-2fa`, { method: 'POST', credentials: 'same-origin' })
    if (res.ok) return void toast.success('2-step login reset.')
    const body = await res.json().catch(() => null)
    toast.error(body?.errors?.[0]?.message ?? 'The reset did not work.')
  }
  return (
    <Button buttonStyle="secondary" onClick={reset}>
      Reset 2-step login
    </Button>
  )
}
