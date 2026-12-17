import type { ReactNode } from 'react'
import { text } from './text'

// What happened just before this page was loaded (?done=): one of our own sentences, never text from the address.
export const Done = ({ what }: { what: string | undefined }) =>
  what && Object.hasOwn(text.done, what) ? <p role="status">{text.done[what as keyof typeof text.done]}</p> : null

// Typed text with its line breaks, which cannot widen the page on a phone.
export const Typed = ({ children }: { children: ReactNode }) => <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{children}</div>

export const Facts = ({ of }: { of: [string, ReactNode][] }) => (
  <dl>
    {of.map(([name, value]) => (
      <div key={name}>
        <dt>{name}</dt>
        <dd>{value}</dd>
      </div>
    ))}
  </dl>
)

const month = new Intl.DateTimeFormat('en-IE', { month: 'long', year: 'numeric', timeZone: 'UTC' })
export const intake = (o: { intakeMonth: number; intakeYear: number }) => month.format(Date.UTC(o.intakeYear, o.intakeMonth - 1))
