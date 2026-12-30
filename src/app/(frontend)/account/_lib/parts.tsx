import type { ReactNode } from 'react'
import { Said } from './Fresh'
import { text } from './text'
import { Time } from './Time'

// What happened just before this page was loaded (?done=): one of our own sentences, never text from the address.
// `when`: the ones this page has, each with whether it fits what is stored.
export const Done = ({ what, when }: { what: string | undefined; when: Partial<Record<keyof typeof text.done, boolean>> }) =>
  what && Object.hasOwn(when, what) && when[what as keyof typeof when] ? (
    <p role="status">
      {text.done[what as keyof typeof text.done]}
      <Said />
    </p>
  ) : null

// A booking that IEC ended, until the student books again or its time has passed.
export const IecCancelled = ({ at }: { at: string | undefined }) =>
  at ? (
    <p role="status">
      {text.consultations.iecCancelled[0]} <Time at={at} />
      {text.consultations.iecCancelled[1]}
    </p>
  ) : null

// Why somebody who pressed "Book", "Save" or "Apply" is asked for an account first.
export const Why = ({ next }: { next: string }) => {
  const why = text.why[next.split('?')[0]]
  return why ? <p>{why}</p> : null
}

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
