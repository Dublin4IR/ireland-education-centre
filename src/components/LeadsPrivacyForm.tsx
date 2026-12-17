'use client'

import { useRef, useState } from 'react'

type Found = {
  quoteRequests: { id: number | string; createdAt: string; status: string }[]
  signups: { id: number | string; pillar: string; createdAt: string; confirmed: boolean }[]
}

// Plain form: labels, buttons, keyboard only. Each step asks the server, which checks Admin and 2-step again. Nothing
// typed here goes into a URL, and nothing is logged by this page.
export const LeadsPrivacyForm = () => {
  const [email, setEmail] = useState('')
  const [came, setCame] = useState(false)
  // The rows shown belong to the address they were found for, kept with them. Export and delete use that address, never
  // what is in the box now.
  const [found, setFound] = useState<(Found & { email: string }) | null>(null)
  const [exported, setExported] = useState<string | null>(null)
  const [asking, setAsking] = useState(false) // the second step of a delete
  const [message, setMessage] = useState<{ kind: 'status' | 'alert'; text: string } | null>(null)
  const [busy, setBusy] = useState(false) // from the click until the answer: the whole form is locked
  const ticked = useRef(false) // `came` as of now, for an answer that arrives later
  const running = useRef(false) // the same, but at once: two clicks in one moment cannot both pass

  // One request at a time. Returns the answer, or null after saying what went wrong.
  const call = async (action: 'find' | 'export' | 'delete', address: string) => {
    if (running.current) return null
    running.current = true
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/api/leads/privacy', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: address, action, requestCameFromThisAddress: came }), // the tick is needed to get here
      })
      const body = await res.json().catch(() => null)
      if (res.ok) return body
      setMessage({ kind: 'alert', text: body?.errors?.[0]?.data?.errors?.[0]?.message ?? body?.errors?.[0]?.message ?? 'That did not work.' })
    } catch {
      setMessage({ kind: 'alert', text: 'That did not work.' }) // no network, or the answer never came
    } finally {
      running.current = false
      setBusy(false)
    }
    return null
  }
  const reset = () => {
    setFound(null)
    setExported(null)
    setAsking(false)
  }
  const find = async (event: { preventDefault: () => void }) => {
    event.preventDefault()
    if (running.current || !came) return
    reset()
    const address = email
    const body = await call('find', address)
    if (!body || !ticked.current) return // the tick was taken back while the answer was on its way: show nothing
    setFound({ ...body, email: address })
    if (!body.quoteRequests.length && !body.signups.length) setMessage({ kind: 'status', text: 'Nothing is held for that address.' })
  }
  const exportRows = async () => {
    const body = found && came && (await call('export', found.email))
    if (body) setExported(JSON.stringify(body, null, 2))
  }
  const erase = async () => {
    const body = found && came && (await call('delete', found.email))
    if (!body) return
    reset()
    setMessage({ kind: 'status', text: `Deleted ${body.deleted.quoteRequests} quote request(s) and ${body.deleted.signups} sign-up(s). This cannot be undone.` })
  }
  const total = found ? found.quoteRequests.length + found.signups.length : 0

  return (
    <>
      <p>
        For a person with no account. Check that the request really came from the address, for example by replying to it, then tick the box. Each step is checked again by the server. Only an Admin with 2-step login can use this.
      </p>
      <form onSubmit={find}>
        <p>
          <label htmlFor="privacy-email">Email address of the person</label>
          <br />
          <input id="privacy-email" name="email" type="email" required autoComplete="off" value={email} disabled={busy} onChange={(e) => (setEmail(e.target.value), setCame((ticked.current = false)), reset())} />
        </p>
        <p>
          <input id="privacy-came" name="came" type="checkbox" checked={came} disabled={busy} onChange={(e) => (setCame((ticked.current = e.target.checked)), e.target.checked || reset())} />{' '}
          <label htmlFor="privacy-came">I checked that this request came from this address</label>
        </p>
        <p>
          <button type="submit" disabled={busy || !email || !came}>
            Find
          </button>
        </p>
      </form>
      {message && <p role={message.kind}>{message.text}</p>}
      {found && total > 0 && (
        <section aria-labelledby="privacy-found">
          <h2 id="privacy-found">What is held for {found.email}</h2>
          <p>
            {found.quoteRequests.length} quote request(s) and {found.signups.length} sign-up(s).
          </p>
          <ul>
            {found.quoteRequests.map((r) => (
              <li key={`q${r.id}`}>
                Quote request {r.id}, {r.status}, received {r.createdAt.slice(0, 10)}
              </li>
            ))}
            {found.signups.map((r) => (
              <li key={`s${r.id}`}>
                Sign-up {r.id}, list {r.pillar}, {r.confirmed ? 'confirmed' : 'not confirmed'}, received {r.createdAt.slice(0, 10)}
              </li>
            ))}
          </ul>
          <p>
            <button type="button" disabled={busy} onClick={exportRows}>
              Export everything held
            </button>{' '}
            <button type="button" disabled={busy} onClick={() => setAsking(true)}>
              Delete everything held
            </button>
          </p>
          {asking && (
            <div role="alertdialog" aria-labelledby="privacy-sure">
              <p id="privacy-sure">
                This permanently deletes {found.quoteRequests.length} quote request(s) and {found.signups.length} sign-up(s) for {found.email}. It cannot be undone.
              </p>
              <button type="button" disabled={busy} onClick={erase}>
                Yes, delete them
              </button>{' '}
              <button type="button" disabled={busy} onClick={() => setAsking(false)}>
                No, keep them
              </button>
            </div>
          )}
          {exported && (
            <>
              <h3 id="privacy-export">Export</h3>
              <p>
                <a href={`data:application/json;charset=utf-8,${encodeURIComponent(exported)}`} download="leads-export.json">
                  Download as a file
                </a>
              </p>
              <pre aria-labelledby="privacy-export" tabIndex={0}>
                {exported}
              </pre>
            </>
          )}
        </section>
      )}
    </>
  )
}
