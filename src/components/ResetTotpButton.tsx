'use client'

import { Button, toast, useConfig, useDocumentInfo } from '@payloadcms/ui'
import { useRef, useState } from 'react'

// Shown to Admins on another person's page (the condition is in src/collections/Users.ts; the server checks again).
export const ResetTotpButton = () => {
  const { id } = useDocumentInfo()
  const { config } = useConfig()
  const [password, setPassword] = useState('')
  const busy = useRef(false) // a second reset would end the password that the first one shows
  const reset = async () => {
    if (busy.current) return
    if (!window.confirm('Reset 2-step login for this person? They are signed out, get a new password, which you see next, and must set up a new phone.')) return
    busy.current = true
    try {
      const res = await fetch(`${config.routes.api}/users/${id}/reset-2fa`, { method: 'POST', credentials: 'same-origin' })
      const body = await res.json().catch(() => null)
      if (res.ok && body?.password) return setPassword(body.password)
      toast.error(body?.errors?.[0]?.message ?? 'The reset did not work.')
    } catch {
      toast.error('No answer came, so the reset may or may not have happened. Try again.')
    } finally {
      busy.current = false
    }
  }
  if (!password) {
    return (
      <Button buttonStyle="secondary" onClick={reset}>
        Reset 2-step login
      </Button>
    )
  }
  return (
    <div role="status">
      <p>2-step login reset. The new password of this person:</p>
      <p>
        <code style={{ fontSize: '1.25rem', userSelect: 'all' }}>{password}</code>
      </p>
      <p>It is shown only once. Pass it on in a safe way: in person or by phone, not by email.</p>
      <Button buttonStyle="secondary" onClick={() => setPassword('')}>
        Close
      </Button>
    </div>
  )
}
