'use client'

import { useRouter } from 'next/navigation'
import { createContext, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode, type RefObject } from 'react'
import { signInPath } from './next'
import { text } from './text'

// `saved`: it failed, but what was typed is stored.
export type Answer = { ok: true; res: Response } | { ok: false; status: number; message: string; errors: Record<string, string>; saved?: boolean }

// The student this page was made for, kept from the first draw. Not read again from props: after `router.refresh()` the
// layout brings the id of whoever is signed in now, and the typed text is still the old student's. The server only
// refuses when it differs from the session (PAGE_HEADER in src/accounts/endpoints.ts).
let pageFor: string | undefined
export const ForStudent = ({ id }: { id?: string }) => {
  useState(() => void (pageFor = id))
  return null
}

export const forStudent = (): Record<string, string> => (pageFor ? { 'x-iec-student': pageFor } : {})

// One call to our own API. Never throws.
export const call = async (path: string, body: unknown, method = 'POST'): Promise<Answer> =>
  answerOf(await fetch(`/api${path}`, { method, headers: { 'content-type': 'application/json', ...forStudent() }, body: JSON.stringify(body) }).catch(() => null))

// What our API answered, as a form shows it. Null: no answer at all.
export const answerOf = async (res: Response | null): Promise<Answer> => {
  if (!res) return { ok: false, status: 0, message: text.form.network, errors: {} }
  if (res.ok) return { ok: true, res }
  const error = (await res.json().catch(() => null))?.errors?.[0] as { message?: string; data?: { errors?: { path: string; message: string }[] } } | undefined
  const errors = Object.fromEntries((error?.data?.errors ?? []).map((e) => [e.path, e.message]))
  const message =
    res.status === 429 ? text.form.tooMany : res.status >= 500 ? text.form.failed : Object.keys(errors).length ? text.form.check : (error?.message ?? text.form.failed)
  return { ok: false, status: res.status, message, errors }
}

// The API says "not signed in" when the database is down as well. The sign-in page tells the two apart (session.ts): it
// fails then, and it sends someone who is signed in (maybe as somebody else, on this browser) on to their account.
const sessionState = async () => {
  const page = await fetch('/account/sign-in').catch(() => null)
  return !page?.ok ? 'down' : page.redirected ? 'other' : 'ended'
}

const Errors = createContext<Record<string, string>>({})
// A signed-in form: the browser must not fill it again with what an earlier student typed ("Back" after somebody else
// signed in). Fields lose their autocomplete token there, on purpose, for shared computers (WCAG 1.3.5 is waived for it).
const Signed = createContext(false)

// What the student changed and did not save yet: every field that differs from its stored value. Passwords do not count:
// they are never kept.
type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
const controls = (form: HTMLFormElement | null) => [...(form?.querySelectorAll<Control>('input:not([type=password]), textarea, select') ?? [])]
const isTick = (field: Control): field is HTMLInputElement => field.type === 'checkbox' || field.type === 'radio'
const valueOf = (field: Control) => (isTick(field) ? field.checked : field.value.trim())
// The stored value, once it is another one than the page came with. Not kept as the field's own default: React puts
// that back whenever it draws the field again, and never changes it for a choice.
const stored = new WeakMap<Control, string | boolean>()
const loaded = (field: Control) =>
  isTick(field)
    ? field.defaultChecked
    : 'options' in field
      ? (([...field.options].find((o) => o.defaultSelected) ?? field.options[0])?.value ?? '')
      : field.defaultValue.trim()
const changed = (form: HTMLFormElement | null) =>
  new Set(controls(form).filter((field) => valueOf(field) !== (stored.get(field) ?? loaded(field))).map((field) => field.name))
// From what was sent, not from the fields: someone may have typed on meanwhile.
const markStored = (form: HTMLFormElement, sent: FormData) => {
  for (const field of controls(form)) stored.set(field, isTick(field) ? sent.getAll(field.name).includes(field.value) : String(sent.get(field.name) ?? '').trim())
}

const never = () => () => undefined

type Props = {
  // `changed`: the names of the fields the student changed. Null: there was nothing to send.
  run: (data: FormData, pressed: string, changed: Set<string>) => Promise<Answer> | null
  button: string
  second?: { value: string; label: string } // another way to submit; `pressed` is its value
  about?: string // what the button is about, for screen readers, when a page has many of them
  open?: boolean // works without signing in
  lost?: string // `open`, and it works only once: what to say, with a link to sign in, when the answer did not arrive
  ask?: (pressed: string) => string | undefined // a question to confirm first
  onError?: ReactNode // shown with every error
  warn?: boolean // ask before leaving with something changed that is not saved
  clear?: boolean // empty the fields after it worked
  // After it worked: go to a page, show something in place of the form, or stay and say `said`.
  go?: string | ((answer: Record<string, unknown>, pressed: string) => string | undefined)
  after?: ReactNode
  said?: string
  children?: ReactNode
}

export const Form = ({ run, button, second, about, open, lost, ask, onError, warn, clear, go, after, said, children }: Props) => {
  const router = useRouter()
  const form = useRef<HTMLFormElement>(null)
  const result = useRef<HTMLDivElement>(null)
  const busy = useRef(false) // not state: a second press can come before React draws again
  const leaving = useRef(false)
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState('') // what to say
  // Pressed before the scripts are ready, the browser would send the form itself, and the text would be lost.
  const ready = useSyncExternalStore(never, () => true, () => false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<{ message: string; signIn?: string } | null>(null)

  useEffect(() => {
    if (!warn) return
    const leave = (event: BeforeUnloadEvent) => {
      if (!leaving.current && changed(form.current).size) event.preventDefault()
    }
    window.addEventListener('beforeunload', leave)
    return () => window.removeEventListener('beforeunload', leave)
  }, [warn])
  // To the first wrong field, whose error is read out with it; or to what took the place of the form.
  useEffect(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), [errors])
  useEffect(() => result.current?.focus(), [done])

  const leave = (to: string) => {
    leaving.current = true
    window.location.assign(to)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const el = event.currentTarget
    const pressed = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value ?? ''
    const question = busy.current ? undefined : ask?.(pressed)
    if (busy.current || (question && !window.confirm(question))) return
    busy.current = true
    setSending(true)
    setDone('')
    setProblem(null)
    setErrors({})
    const data = new FormData(el)
    const answer = await run(data, pressed, changed(el))
    if (!answer) {
      busy.current = false
      setSending(false)
      setDone(text.form.nothing)
      return router.refresh()
    }
    for (const field of el.querySelectorAll<HTMLInputElement>('input[type=password]')) field.value = ''

    const to = answer.ok && typeof go === 'function' ? go(await answer.res.json().catch(() => ({})), pressed) : go
    if (answer.ok && to) return leave(to as string) // stays busy until the page is gone
    const refused = !answer.ok && !open && (answer.status === 401 || answer.status === 403)
    const state = refused ? await sessionState() : 'down'
    const ended = state === 'ended'
    busy.current = false
    setSending(false)
    if (answer.ok) {
      if (clear) el.reset()
      else markStored(el, data)
      setDone(said ?? text.form.saved)
      return router.refresh()
    }
    if (answer.saved) markStored(el, data)
    if (refused && state === 'other') return setProblem({ message: text.form.otherSession })
    if (refused && !ended) return setProblem({ message: text.form.notNow })
    if (ended) {
      const signIn = signInPath(window.location.pathname + window.location.search)
      return changed(el).size ? setProblem({ message: text.form.signedOut, signIn }) : leave(signIn)
    }
    // An error about something this form has no field for still has to be seen.
    const rest = Object.entries(answer.errors).filter(([name]) => !el.elements.namedItem(name))
    setErrors(answer.errors)
    // No answer, or a broken one: it may have been done all the same. Trying again is safe on an `open` form without `lost`.
    const noAnswer = answer.message === text.form.network || answer.message === text.form.failed
    const advice = lost ?? (open ? text.form.again : text.form.look)
    setProblem({
      message: [answer.message, ...(noAnswer ? [advice] : []), ...rest.map(([, message]) => message)].join(' '),
      signIn: noAnswer && lost ? '/account/sign-in' : undefined,
    })
  }

  if (done && after) {
    return (
      <div ref={result} tabIndex={-1} role="status">
        {after}
      </div>
    )
  }
  // method="post": should the browser ever send it by itself, the fields must not be in the address.
  return (
    <form ref={form} method="post" autoComplete={open ? undefined : 'off'} onSubmit={submit}>
      <Signed value={!open}>
        <Errors value={errors}>{children}</Errors>
      </Signed>
      <div role="alert">
        {problem ? (
          <p>
            {problem.message} {problem.signIn ? <a href={problem.signIn}>{text.signIn.title}</a> : null}
          </p>
        ) : null}
        {problem ? onError : null}
      </div>
      <p>
        <button type="submit" value="" disabled={!ready} aria-disabled={sending} aria-label={about && `${button}: ${about}`}>
          {button}
        </button>{' '}
        {second ? (
          <button type="submit" value={second.value} disabled={!ready} aria-disabled={sending}>
            {second.label}
          </button>
        ) : null}
      </p>
      <p role="status">{sending ? text.form.sending : done}</p>
    </form>
  )
}

type FieldProps = {
  name: string
  label: ReactNode
  hint?: ReactNode
  type?: 'text' | 'email' | 'tel' | 'password' | 'date' | 'checkbox' | 'textarea' | 'select' | 'file'
  accept?: string
  value?: string
  checked?: boolean
  required?: boolean
  minLength?: number
  maxLength?: number
  inputMode?: 'numeric'
  autoComplete?: string
  children?: ReactNode // the options of a select
}

// A label, its control, and its hint and error tied to it.
export const Field = ({ name, label, hint, type = 'text', value = '', checked, children, ...rest }: FieldProps) => {
  const error = useContext(Errors)[name]
  const signed = useContext(Signed)
  const id = useId()
  // The page was read again and the stored value is another one: show it, unless the student changed this field.
  const control = useRef<Control>(null)
  const ref = control as RefObject<never>
  const was = useRef({ value, checked })
  useEffect(() => {
    const [field, before] = [control.current, was.current]
    was.current = { value, checked }
    if (!field) return
    const [came, next] = isTick(field) ? [!!before.checked, !!checked] : [before.value.trim(), value.trim()]
    const old = stored.get(field) ?? came // what was saved here since then is not a change either
    if (old === next) return
    if (valueOf(field) === old) {
      if (isTick(field)) field.checked = !!checked
      else field.value = value
    }
    stored.set(field, next)
  }, [value, checked])
  const described = [hint && `${id}h`, error && `${id}e`].filter(Boolean).join(' ') || undefined
  const common = { ...rest, autoComplete: signed && type !== 'password' ? 'off' : rest.autoComplete, id, name, 'aria-describedby': described, 'aria-invalid': error ? true : undefined }
  const size = { display: 'block', width: '100%', maxWidth: '30em', boxSizing: 'border-box' } as const
  return (
    <div style={{ margin: '1em 0' }}>
      {type === 'checkbox' ? <input {...common} ref={ref} type="checkbox" autoComplete="off" defaultChecked={checked} /> : null} <label htmlFor={id}>{label}</label>
      {type === 'textarea' ? <textarea {...common} ref={ref} rows={5} defaultValue={value} style={size} /> : null}
      {type === 'select' ? (
        <select {...common} ref={ref} defaultValue={value} style={size}>
          {children}
        </select>
      ) : null}
      {type === 'checkbox' || type === 'textarea' || type === 'select' ? null : (
        <input {...common} ref={ref} type={type} defaultValue={type === 'password' ? undefined : value} style={size} />
      )}
      {hint ? <div id={`${id}h`}>{hint}</div> : null}
      {error ? <div id={`${id}e`}>{error}</div> : null}
    </div>
  )
}

// Only a bot fills this in (T1-13). Off the screen, out of the tab order, and not read out.
export const Trap = () => (
  <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px' }}>
    <label>
      {text.form.trap} <input name="website" type="text" tabIndex={-1} autoComplete="off" />
    </label>
  </div>
)
