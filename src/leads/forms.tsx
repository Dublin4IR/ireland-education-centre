'use client'

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { checkQuote, checkSignup, MAX_MESSAGE, OTHER, type Checked } from './rules'
import { text } from './text'
import { Field, Trap, Wrong } from './ui'

// The public forms. Without JavaScript each is a plain form that posts to our endpoint and comes back by a redirect
// (src/leads/endpoints.ts). With it, the same endpoint is asked in JSON and the page stays, so nothing typed is lost.
// What is typed is kept nowhere but in the boxes.

type Errors = Record<string, string>
type Box = (name: string) => { id: string; name: string; 'aria-invalid'?: true; 'aria-describedby'?: string }

const onInput = (redraw: () => void) => {
  document.addEventListener('input', redraw)
  return () => document.removeEventListener('input', redraw)
}
// What a box holds now, also when it was filled before the scripts were ready. Null: they are not.
const useTyped = (id: string) =>
  useSyncExternalStore(onInput, () => (document.getElementById(id) as HTMLInputElement | null)?.value ?? '', () => null)

type Props = {
  action: string
  done: string
  button: string
  above: ReactNode // goes away with the form
  problems?: ReactNode // what a refusal without JavaScript said: goes when the form is sent with it
  check: (body: Record<string, unknown>) => Checked<unknown> // the server's own check: what it refuses is not sent
  children: (box: Box, errors: Errors) => ReactNode
  reply?: boolean // show the server's `message` in place of `done`
}

const LeadForm = ({ action, done, button, above, problems, check, children, reply }: Props) => {
  const form = useRef<HTMLFormElement>(null)
  const thanks = useRef<HTMLParagraphElement>(null)
  const busy = useRef(false) // not state: a second press can come before React draws again
  const [state, setState] = useState<'new' | 'open' | 'sending' | 'done'>('new')
  const [errors, setErrors] = useState<Errors>({})
  const [problem, setProblem] = useState('')
  const [words, setWords] = useState(done) // what is said when it worked
  const [refusals, setRefusals] = useState(0) // moves the focus, which a reason that goes must not
  useEffect(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), [refusals])
  // The browser's own bubble names one wrong box and stops the send. Here and not in the page: without JavaScript it stays.
  useEffect(() => void (form.current && (form.current.noValidate = true)), [])
  useEffect(() => thanks.current?.focus(), [state])

  const refuse = (wrong: Errors, words: string) => {
    setState('open')
    setErrors(wrong)
    setProblem(words)
    setRefusals((n) => n + 1)
  }

  // A reason goes as soon as its box is changed. "Tell us the topic" is asked for by the topic, so its reason goes with that too.
  const changed = (event: FormEvent<HTMLFormElement>) => {
    const { name } = event.target as HTMLInputElement
    const left = Object.fromEntries(Object.entries(errors).filter(([path]) => path !== name && !(name === 'topic' && path === 'topicOther')))
    if (Object.keys(left).length === Object.keys(errors).length) return
    setErrors(left)
    if (!Object.keys(left).length) setProblem('')
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const el = event.currentTarget
    if (busy.current) return
    const isTick = (name: string) => (el.elements.namedItem(name) as HTMLInputElement).type === 'checkbox'
    const body = Object.fromEntries([...new FormData(el)].map(([name, value]) => [name, isTick(name) || value]))
    const checked = check(body)
    if (!checked.ok) return refuse(checked.errors, text.check)
    busy.current = true
    setErrors({})
    setProblem('')
    setState('sending')
    const res = await fetch(action, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    const error = res?.ok ? undefined : ((await res?.json().catch(() => null))?.errors?.[0] as { message?: string; data?: { errors?: { path: string; message: string }[] } } | undefined)
    busy.current = false
    if (res?.ok) {
      if (reply) setWords((await res.json().catch(() => null))?.message || done)
      return setState('done')
    }
    const wrong = error?.data?.errors ?? []
    // A reason that has no box here still has to be seen.
    const rest = wrong.filter((e) => !el.elements.namedItem(e.path)).map((e) => e.message)
    refuse(Object.fromEntries(wrong.map((e) => [e.path, e.message])), wrong.length ? [text.check, ...rest].join(' ') : (error?.message ?? text.noAnswer))
  }

  if (state === 'done') return <p ref={thanks} role="status" tabIndex={-1}>{words}</p>
  const box: Box = (name) => ({ id: name, name, ...(errors[name] ? { 'aria-invalid': true, 'aria-describedby': `${name}-wrong` } : {}) })
  return (
    <>
      {above}
      {state === 'new' ? problems : null}
      <form ref={form} method="post" action={action} onSubmit={submit} onInput={changed}>
        {children(box, errors)}
        <Trap />
        {problem ? <p role="alert">{problem}</p> : null}
        <button type="submit" aria-disabled={state === 'sending' || undefined}>{button}</button>
        {state === 'sending' ? <p role="status">{text.sending}</p> : null}
      </form>
    </>
  )
}

export const QuoteForm = ({ topics, problems, children }: { topics: string[]; problems?: ReactNode; children: ReactNode }) => {
  const topic = useTyped('topic')
  const message = useTyped('message')
  const { labels } = text.quote
  return (
    <LeadForm
      action="/api/quote-requests/submit"
      done={text.quote.done}
      reply
      button={text.quote.submit}
      above={children}
      problems={problems}
      check={(body) => checkQuote(body, topics)}
    >
      {(box, errors) => (
        <>
          <Field name="companyName" label={labels.companyName} error={errors.companyName}>
            <input {...box('companyName')} required maxLength={200} autoComplete="organization" />
          </Field>
          <Field name="contactName" label={labels.contactName} error={errors.contactName}>
            <input {...box('contactName')} required maxLength={100} autoComplete="name" />
          </Field>
          <Field name="email" label={labels.email} error={errors.email}>
            <input {...box('email')} type="email" required maxLength={254} autoComplete="email" />
          </Field>
          <Field name="teamSize" label={labels.teamSize} error={errors.teamSize}>
            <input {...box('teamSize')} type="number" required min={1} max={100000} step={1} inputMode="numeric" />
          </Field>
          <Field name="topic" label={labels.topic} error={errors.topic}>
            <select {...box('topic')} required defaultValue="">
              <option value="" disabled>
                {text.quote.choose}
              </option>
              {topics.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
              <option value={OTHER}>{OTHER}</option>
            </select>
          </Field>
          {/* Needed only when the topic is "Other". The server checks it; without JavaScript the browser asks for it only
              when "Other" is the one choice there is. */}
          <Field name="topicOther" label={`${labels.topicOther} (${OTHER})`} error={errors.topicOther}>
            <input {...box('topicOther')} maxLength={200} required={topics.length === 0 || topic === OTHER} />
          </Field>
          {/* `maxLength` cuts a pasted text without a word, so it goes as soon as we can count. Not a live region, and not
              tied to the box: a screen reader would say the count at every key. */}
          <Field name="message" label={labels.message} error={errors.message}>
            <textarea {...box('message')} rows={5} maxLength={message === null ? MAX_MESSAGE : undefined} />
            {message === null ? null : <small style={{ display: 'block' }}>{text.count(message.length, MAX_MESSAGE)}</small>}
          </Field>
        </>
      )}
    </LeadForm>
  )
}

export const NotifyForm = ({ pillar, problems, children }: { pillar: string; problems?: ReactNode; children: ReactNode }) => {
  const { labels } = text.notify
  return (
    <LeadForm action="/api/signups/subscribe" done={text.notify.done} button={text.notify.submit} above={children} problems={problems} check={checkSignup}>
      {(box, errors) => (
        <>
          <input type="hidden" name="pillar" value={pillar} />
          <Field name="email" label={labels.email} error={errors.email}>
            <input {...box('email')} type="email" required maxLength={254} autoComplete="email" />
          </Field>
          <p>
            <input {...box('isAdult')} type="checkbox" required />
            <label htmlFor="isAdult"> {labels.isAdult}</label>
            <Wrong name="isAdult" error={errors.isAdult} />
          </p>
          <p>
            <input {...box('marketingConsent')} type="checkbox" />
            <label htmlFor="marketingConsent"> {labels.marketingConsent}</label>
            <Wrong name="marketingConsent" error={errors.marketingConsent} />
          </p>
        </>
      )}
    </LeadForm>
  )
}
