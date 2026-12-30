'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'

type Props = {
  path: string // under /api
  button: string
  about?: string // what the button is about, for screen readers, when a page has many of them
  fixed?: Record<string, string> // sent along with the fields
  ask?: string // a question to confirm first
  keep?: boolean // leave the fields filled in after it worked
  top?: boolean // what worked is said by the page's ActionResult, because the form often goes with what it did
  children?: ReactNode
}

const NO_ANSWER = 'No answer came from the server. It may have been done all the same: reload this page and look before you try again.'

const results = new EventTarget()
const say = (text: string) => results.dispatchEvent(new CustomEvent('said', { detail: text }))

// One place on a page for what its forms (`top`) have done. It is always there, or a screen reader would not read the words.
export const ActionResult = () => {
  const [said, setSaid] = useState('')
  useEffect(() => {
    const hear = (event: Event) => setSaid((event as CustomEvent<string>).detail)
    results.addEventListener('said', hear)
    return () => results.removeEventListener('said', hear)
  }, [])
  return (
    <div role="status" style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--theme-bg)' }}>
      {said && <p style={{ margin: 0, padding: '1em 0' }}><strong>{said}</strong></p>}
    </div>
  )
}

// A plain form on a staff page: sends its fields as JSON, shows the answer, then reloads the page's data.
export const ActionForm = ({ path, button, about, fixed, ask, keep, top, children }: Props) => {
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
    if (top) say('')
    const fields = () => JSON.stringify({ ...Object.fromEntries(new FormData(form)), ...fixed })
    const body = fields()
    const res = await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).catch(() => null)
    const json = await res?.json().catch(() => null)
    sending.current = false
    setBusy(false)
    // Every answer of ours has words. Without them it came from something in between, such as a gateway that gave up.
    const words = res?.ok ? json?.message : json?.errors?.[0]?.message
    const worked = Boolean(res?.ok && words)
    setAnswer(worked && top ? '' : (words ?? NO_ANSWER))
    if (!worked) return
    if (top) say(words)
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
