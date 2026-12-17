'use client'

import { useRouter } from 'next/navigation'
import { useState, type FormEvent, type ReactNode } from 'react'

type Props = {
  path: string // under /api
  button: string
  about?: string // what the button is about, for screen readers, when a page has many of them
  fixed?: Record<string, string> // sent along with the fields
  ask?: string // a question to confirm first
  keep?: boolean // leave the fields filled in after it worked
  children?: ReactNode
}

// A plain form on a staff page: sends its fields as JSON, shows the answer, then reloads the page's data.
export const ActionForm = ({ path, button, about, fixed, ask, keep, children }: Props) => {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    if (ask && !window.confirm(ask)) return
    setBusy(true)
    const body = JSON.stringify({ ...Object.fromEntries(new FormData(form)), ...fixed })
    const res = await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).catch(() => null)
    const json = await res?.json().catch(() => null)
    setBusy(false)
    setAnswer((res?.ok ? json?.message : json?.errors?.[0]?.message) ?? 'That did not work. Please try again.')
    if (!res?.ok) return
    if (!keep) form.reset()
    router.refresh()
  }
  return (
    <form onSubmit={submit}>
      {children}
      <button type="submit" disabled={busy} aria-label={about && `${button}: ${about}`}>
        {button}
      </button>
      <p role="status">{answer}</p>
    </form>
  )
}
