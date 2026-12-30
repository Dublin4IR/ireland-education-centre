'use client'

import { FieldLabel, ReactSelect, RelationshipField, useConfig, useDocumentInfo, useField } from '@payloadcms/ui'
import type { RelationshipFieldClientProps } from 'payload'
import { useEffect, useId, useState } from 'react'

type Option = { label: string; value: string }
const MOST = 50 // ponytail: the newest that fit; whoever has more hits types one more word

// Choosing an application for a new file. Payload's own box looks at the found names once more in the browser, letter by letter,
// and throws "Müller" away for who typed "Muller". Here the server alone decides (src/applications/label.ts).
const Choose = ({ field, path }: RelationshipFieldClientProps) => {
  const { routes } = useConfig().config
  const { disabled, errorMessage, setValue, showError, value } = useField<string>({ path })
  const inputId = useId()
  const [typed, setTyped] = useState('')
  const [found, setFound] = useState<Option[] | null>(null) // null: asking
  const [chosen, setChosen] = useState<Option | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const stop = new AbortController()
    const timer = setTimeout(async () => {
      const query = new URLSearchParams({ depth: '0', limit: String(MOST), sort: '-createdAt', 'select[label]': 'true', ...(typed.trim() && { 'where[label][like]': typed.trim() }) })
      // As Payload's own box asks: in the body, so that no name stands in an address.
      const res = await fetch(`${routes.api}/applications`, {
        method: 'POST', credentials: 'same-origin', signal: stop.signal, body: query.toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-payload-http-method-override': 'GET' },
      }).catch(() => null)
      const answer = res?.ok ? await res.json().catch(() => null) : null
      if (stop.signal.aborted) return
      setFailed(!answer)
      setFound(((answer?.docs ?? []) as { id: string; label: string }[]).map(({ id, label }) => ({ label, value: id })))
    }, 300)
    return () => {
      clearTimeout(timer)
      stop.abort()
    }
  }, [routes.api, typed])
  return (
    <div className="field-type relationship" id={`field-${path}`}>
      <FieldLabel htmlFor={inputId} label={field.label} path={path} required />
      <ReactSelect
        disabled={disabled}
        filterOption={() => true}
        inputId={inputId}
        isLoading={!found}
        noOptionsMessage={() => (failed ? 'The search did not work. Type again, or reload the page.' : found ? 'No application was found.' : 'Searching...')}
        onChange={(option) => {
          const one = (option as Option | null) ?? null
          setChosen(one)
          setValue(one?.value ?? null)
        }}
        onInputChange={(text) => {
          if (text === typed) return
          setFound(null)
          setTyped(text)
        }}
        options={found ?? []}
        placeholder="Type a name, a course, a college or a month"
        showError={showError}
        value={value ? (chosen ?? undefined) : undefined}
      />
      {showError && <p role="alert">{errorMessage}</p>}
    </div>
  )
}

// On a file that is there the application cannot be changed: Payload's own box shows it, with its link.
export const ApplicationBox = (props: RelationshipFieldClientProps) => (useDocumentInfo().id ? <RelationshipField {...props} /> : <Choose {...props} />)
