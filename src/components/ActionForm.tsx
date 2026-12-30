'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState, type FormEvent, type ReactNode } from 'react'

type Props = {
  path: string // under /api
  button: string
  about?: string // what the button is about, for screen readers, when a page has many of them
  fixed?: Record<string, string> // sent along with the fields
  ask?: string // a question to confirm first
  keep?: boolean // leave the fields filled in after it worked
  children?: ReactNode
}

const NO_ANSWER = 'No answer came from the server. It may have been done all the same: reload this page and look before you try again.'

// A plain form on a staff page: sends its fields as JSON, shows the answer, then reloads the page's data.
export const ActionForm = ({ path, button, about, fixed, ask, keep, children }: Props) => {
  const router = useRouter()
  const sending = useRef(false) // not state: a second press can come before React draws again
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    if (sending.current || (ask && !window.confirm(ask))) return
    sending.current = true
    setBusy(true)
    const fields = () => JSON.stringify({ ...Object.fromEntries(new FormData(form)), ...fixed })
    const body = fields()
    const res = await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).catch(() => null)
    const json = await res?.json().catch(() => null)
    sending.current = false
    setBusy(false)
    // Every answer of ours has words. Without them it came from something in between, such as a gateway that gave up.
    const words = res?.ok ? json?.message : json?.errors?.[0]?.message
    setAnswer(words ?? NO_ANSWER)
    if (!res?.ok || !words) return
    if (!keep && fields() === body) form.reset() // not over what was typed meanwhile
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
