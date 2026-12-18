'use client'

import { useDocumentInfo } from '@payloadcms/ui'
import { useRef, useState } from 'react'

// "Invite to an account" on a quote request (system design 4.4), for Sales and Admin. The endpoint checks the role and
// 2-step itself. Pressed again, it renews the invite; with another address, it adds another company admin.
export const InviteCompany = () => {
  const { id } = useDocumentInfo()
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState<{ kind: 'status' | 'alert'; text: string } | null>(null)
  const busy = useRef(false)
  if (!id) return null

  const invite = async () => {
    if (busy.current) return
    busy.current = true
    setMessage(null)
    try {
      const res = await fetch('/api/company-members/invite-from-quote', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(email.trim() ? { quote: id, email: email.trim() } : { quote: id }),
      })
      const body = await res.json().catch(() => null)
      setMessage(
        res.ok
          ? { kind: 'status', text: 'The invite is on its way. The link works for 7 days.' }
          : { kind: 'alert', text: body?.errors?.[0]?.data?.errors?.[0]?.message ?? body?.errors?.[0]?.message ?? 'That did not work.' },
      )
    } catch {
      setMessage({ kind: 'alert', text: 'That did not work.' })
    } finally {
      busy.current = false
    }
  }

  return (
    <fieldset style={{ margin: '1.5rem 0' }}>
      <legend>Company account</legend>
      <p>Invites the contact to a company account as its company admin. Leave the address empty to use the quote&apos;s.</p>
      <label htmlFor="invite-company-email">Another address (optional)</label>{' '}
      <input id="invite-company-email" type="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />{' '}
      <button type="button" onClick={invite}>
        Invite to an account
      </button>
      <div role={message?.kind === 'alert' ? 'alert' : 'status'}>{message ? <p>{message.text}</p> : null}</div>
    </fieldset>
  )
}
