import type { ReactNode } from 'react'
import { text } from './text'

// Plain building blocks for the lead pages: no styling, no JavaScript. The form posts to our own endpoint, which
// answers with a redirect back to the page (src/leads/endpoints.ts).

type Query = Record<string, string | string[] | undefined>
const list = (value: string | string[] | undefined) => (Array.isArray(value) ? value : value ? [value] : [])

// What the redirect says went wrong. Only names we know are shown: the address is typed by anyone.
export const Problems = ({ query }: { query: Query }) => {
  const errors = list(query.error)
  if (errors.includes('limit')) return <p role="alert">{text.limit}</p>
  const known = errors.filter((e) => Object.hasOwn(text.messages, e))
  if (!known.length) return null
  return (
    <div role="alert">
      <p>{text.problems}</p>
      <ul>
        {known.map((e) => (
          <li key={e}>{text.messages[e]}</li>
        ))}
      </ul>
    </div>
  )
}


// A field people never see: only a bot fills it (T1-13). Off screen, out of the tab order, ignored by screen readers.
export const Trap = () => (
  <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px' }}>
    <label>
      {text.trap}
      <input type="text" name="website" tabIndex={-1} autoComplete="off" />
    </label>
  </div>
)

export const Field = ({ name, label, children }: { name: string; label: string; children: ReactNode }) => (
  <p>
    <label htmlFor={name}>{label}</label>
    <br />
    {children}
  </p>
)

// The page for a link from an email: it shows a button and changes nothing until it is pressed, because mail scanners
// open links. The token travels in the form, not in the address people land on afterwards.
export const TokenButton = ({ action, token, button }: { action: string; token: string; button: string }) => (
  <form method="post" action={action}>
    <input type="hidden" name="token" value={token} />
    <button type="submit">{button}</button>
  </form>
)
