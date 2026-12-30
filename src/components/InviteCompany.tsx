'use client'

import { useDocumentInfo, useFormFields } from '@payloadcms/ui'
import { useRef, useState } from 'react'

type Said = { kind: 'status' | 'alert'; text: string } | null

// Also for an answer without words of ours, such as a time-out on the way.
const NO_ANSWER = 'No answer came from the server. It may have been done all the same: look under Company members before you try again.'

// One POST at a time; the answer, or the server's reason, is shown under the buttons.
const useCall = () => {
  const [said, setSaid] = useState<Said>(null)
  const busy = useRef(false)
  const call = async (path: string, body: object, done: string) => {
    if (busy.current) return
    busy.current = true
    setSaid(null)
    try {
      const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const answer = await res.json().catch(() => null)
      setSaid(res.ok ? { kind: 'status', text: done } : { kind: 'alert', text: answer?.errors?.[0]?.data?.errors?.[0]?.message ?? answer?.errors?.[0]?.message ?? NO_ANSWER })
    } catch {
      setSaid({ kind: 'alert', text: NO_ANSWER })
    } finally {
      busy.current = false
    }
  }
  const shown = <div role={said?.kind === 'alert' ? 'alert' : 'status'}>{said ? <p>{said.text}</p> : null}</div>
  return { call, shown, setSaid }
}

// "Invite to an account" on a quote request (system design 4.4), for Sales and Admin. The endpoint checks the role and
// 2-step itself. Pressed again, it renews the invite; with another address, it adds another company admin. It emails
// someone outside IEC, so it asks first.
export const InviteCompany = () => {
  const { id } = useDocumentInfo()
  const [email, setEmail] = useState('')
  const [asking, setAsking] = useState(false)
  const { call, shown, setSaid } = useCall()
  if (!id) return null
  const to = email.trim()

  const send = async () => {
    setAsking(false)
    await call('/api/company-members/invite-from-quote', to ? { quote: id, email: to } : { quote: id }, 'The invite is on its way. The link works for 7 days.')
  }

  return (
    <fieldset style={{ margin: '1.5rem 0' }}>
      <legend>Company account</legend>
      <p>Invites the contact to a company account as its company admin. Leave the address empty to use the quote&apos;s.</p>
      <label htmlFor="invite-company-email">Another address (optional)</label>{' '}
      <input id="invite-company-email" type="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />{' '}
      {asking ? (
        <>
          <p>{to ? `Email an invite to ${to}?` : "Email an invite to the quote's address?"}</p>
          <button type="button" onClick={send}>
            Yes, send the invite
          </button>{' '}
          <button type="button" onClick={() => setAsking(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" onClick={() => (setSaid(null), setAsking(true))}>
          Invite to an account
        </button>
      )}
      {shown}
    </fieldset>
  )
}

// On a company member row: Sales or Admin withdraws an invite nobody has joined with (its link stops working). Once
// someone has joined, only the company's own admins remove them, under the last-admin rule.
export const WithdrawInvite = () => {
  const { id } = useDocumentInfo()
  const joined = useFormFields(([fields]) => Boolean(fields?.account?.value))
  const { call, shown } = useCall()
  if (!id || joined) return null
  const withdraw = () => {
    if (window.confirm('Withdraw this invite? Its link stops working.')) void call('/api/company-members/remove', { member: id }, 'The invite is withdrawn.')
  }
  return (
    <fieldset style={{ margin: '1.5rem 0' }}>
      <legend>Waiting invite</legend>
      <button type="button" onClick={withdraw}>
        Withdraw the invite
      </button>
      {shown}
    </fieldset>
  )
}
