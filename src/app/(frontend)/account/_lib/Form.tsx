'use client'

import { useRouter } from 'next/navigation'
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode, type RefObject } from 'react'
import { OTHER_PAGE } from '../../../../accounts/rules'
import { arrive, dropSent, hereOn, keepTyped, onLook, signedOut, typedAt, type Page } from '../../../../typed'
import { signInPath } from './next'
import { text } from './text'

// A browser that translates the page puts every loose text into an element of its own, and React then cannot find or change it.
// So on these pages a text that changes without a reload, beside other things, has a <span> to itself: React can replace what is in it.

// `saved`: it failed, but what was typed is stored.
export type Answer = { ok: true; res: Response } | { ok: false; status: number; message: string; errors: Record<string, string>; saved?: boolean }

// Whose page this is (src/typed.ts), from when it was loaded. After `router.refresh()` the layout brings the id of whoever is signed
// in now: is that somebody else, the page is loaded anew. The server only refuses when the id differs from the session
// (PAGE_HEADER in src/accounts/endpoints.ts).
let page: Page | undefined
// Something worked that leads to another page: no form here asks before leaving, and none keeps a text any more.
let leaving = false
const useHere = () => useSyncExternalStore(onLook, () => hereOn(page), () => 'mine' as const)
export const isMine = () => hereOn(page) === 'mine'

// First on every page of somebody who is signed in (src/site/SiteShell.tsx). `login`: loginOf() that person. `site`: a public page,
// where only the menu is about that person.
export const ForStudent = ({ id, login, site }: { id?: string; login?: number; site?: boolean }) => {
  const here = useHere()
  // Before the effects of the forms, which look at what is kept.
  useLayoutEffect(() => {
    if (page) return void (page.who !== id && loadAnew())
    leaving = false
    page = id ? arrive(id, login) : undefined
    if (page?.old) loadAnew()
  }, [id, login])
  useLayoutEffect(() => () => void (page = undefined), [])
  // With something typed the page stays: its owner may still copy it.
  useEffect(() => {
    if (here !== 'mine' && !leaving && ![...document.forms].some((form) => changed(form).size)) loadAnew()
  }, [here])
  if (here === 'mine') return null
  return (
    <div role="alert" style={{ position: 'sticky', top: 0, zIndex: 1, padding: '0.5em 1em', border: '2px solid', background: 'Canvas', color: 'CanvasText' }}>
      <p>
        <span>{site ? text.form.menuOld : text.form[here]}</span>{' '}
        {here === 'out' && !site ? <a href={signInPath(window.location.pathname + window.location.search)} target="_blank" rel="noopener">{text.form.signInTab}</a> : null}
      </p>
    </div>
  )
}
const loadAnew = () => {
  leaving = true
  window.location.reload()
}
// Signing out here, or deleting the account, also ends every text kept in this tab.
export const leaveHere = (): void => signedOut(page?.login)

// Ends what the tab keeps of one form (src/typed.ts).
export const dropKept = (place?: string): void => {
  if (place) keepTyped(page, place, {})
}

// First in a form with one box `body`: a text that was sent after all is not put back into it.
export const NotIfSent = ({ place, newest }: { place: string; newest?: string }) => {
  useEffect(() => {
    dropSent(page, place, newest)
    // Once: only what was kept before this page can have been sent already.
  }, [])
  return null
}

export const forStudent = (): Record<string, string> => (page ? { 'x-iec-student': page.who } : {})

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

export const Errors = createContext<Record<string, string>>({})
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
const isChanged = (field: Control) => valueOf(field) !== (stored.get(field) ?? loaded(field))
const changed = (form: HTMLFormElement | null) => new Set(controls(form).filter(isChanged).map((field) => field.name))
// What may be kept in the tab (src/typed.ts): texts and choices, never a tick or a file. Passwords are no `controls`.
const texts = (form: HTMLFormElement) => controls(form).filter((field) => !isTick(field) && field.type !== 'file')
// From what was sent, not from the fields: someone may have typed on meanwhile.
const markStored = (form: HTMLFormElement, sent: FormData) => {
  for (const field of controls(form)) stored.set(field, isTick(field) ? sent.getAll(field.name).includes(field.value) : String(sent.get(field.name) ?? '').trim())
}

// Empties the form, but what was typed while it was on its way stays.
const empty = (form: HTMLFormElement, sent: FormData) => {
  const typed = texts(form).flatMap((field) => (field.value === sent.get(field.name) ? [] : [[field, field.value] as const]))
  form.reset()
  for (const [field, value] of typed) field.value = value
}

const Place = createContext<string | undefined>(undefined) // the `keep` of the form around a field
const Shut = createContext(false) // the fields take no typing: the page is not of whoever is here now
const never = () => () => undefined
// The scripts are ready.
const useReady = () => useSyncExternalStore(never, () => true, () => false)

type Props = {
  // `changed`: the names of the fields the student changed. Null: there was nothing to send.
  run: (data: FormData, pressed: string, changed: Set<string>) => Promise<Answer> | null
  button: string
  second?: { value: string; label: string } // another way to submit; `pressed` is its value. The fields take no typing meanwhile: the page goes away after it
  about?: string // what the button is about, for screen readers, when a page has many of them
  open?: boolean // works without signing in
  lost?: string // `open`, and it works only once: what to say, with a link to sign in, when the answer did not arrive
  ask?: (pressed: string) => string | undefined // a question to confirm first
  onError?: ReactNode // shown with every error
  warn?: boolean // ask before leaving with something changed that is not saved
  keep?: string // keep what is typed in this browser tab until it is saved, under this name
  back?: string // what to say when such a text is in the form again
  clear?: boolean // empty the fields after it worked
  // After it worked: go to a page, show something in place of the form, or stay and say `said`.
  go?: string | ((answer: Record<string, unknown>, pressed: string) => string | undefined)
  after?: ReactNode
  said?: string
  // After it worked: the server's `message` in place of `said`. A function takes it elsewhere, such as above a list whose row goes.
  reply?: boolean | ((message: string) => void)
  children?: ReactNode
}

export const Form = ({ run, button, second, about, open, lost, ask, onError, warn, keep, back: backSays = text.form.kept, clear, go, after, said, reply, children }: Props) => {
  const router = useRouter()
  const form = useRef<HTMLFormElement>(null)
  const result = useRef<HTMLDivElement>(null)
  const busy = useRef(false) // not state: a second press can come before React draws again
  const [sending, setSending] = useState(false)
  const [locked, setLocked] = useState(false) // takes no typing
  const [done, setDone] = useState('') // what to say
  const [back, setBack] = useState(false) // holds a text kept from before
  // Pressed before the scripts are ready, the browser would send the form itself, and the text would be lost.
  const ready = useReady()
  const shut = useHere() !== 'mine'
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<{ message: string; signIn?: string } | null>(null)

  useEffect(() => {
    if (!warn) return
    const leave = (event: BeforeUnloadEvent) => {
      if (!leaving && changed(form.current).size) event.preventDefault()
    }
    window.addEventListener('beforeunload', leave)
    return () => window.removeEventListener('beforeunload', leave)
  }, [warn])
  // The fields have put back what was kept: their effects run before this one.
  useEffect(() => {
    if (!keep) return
    const before = Object.keys(typedAt(page, keep)).length > 0
    keepNow(form.current!) // also what was typed before the scripts were ready
    setBack(before && changed(form.current).size > 0)
  }, [keep])
  // To the first wrong field, whose error is read out with it; or to what took the place of the form.
  useEffect(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), [errors])
  useEffect(() => result.current?.focus(), [done])

  // What differs from the stored values now, in place of what was kept.
  const keepNow = (el: HTMLFormElement) => {
    if (!keep || leaving) return
    keepTyped(page, keep, Object.fromEntries(texts(el).filter(isChanged).map((field) => [field.name, field.value])))
    if (!changed(el).size) setBack(false)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!isMine()) return // ForStudent says why
    const el = event.currentTarget
    const pressed = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value ?? ''
    const question = busy.current ? undefined : ask?.(pressed)
    if (busy.current || (question && !window.confirm(question))) return
    busy.current = true
    setSending(true)
    setLocked(pressed !== '' && pressed === second?.value)
    setDone('')
    setProblem(null)
    setErrors({})
    const data = new FormData(el)
    const answer = await run(data, pressed, changed(el))
    if (!answer) {
      busy.current = false
      setSending(false)
      setLocked(false)
      setDone(text.form.nothing)
      return router.refresh()
    }
    for (const field of el.querySelectorAll<HTMLInputElement>('input[type=password]')) field.value = ''

    const to = answer.ok && typeof go === 'function' ? go(await answer.res.json().catch(() => ({})), pressed) : go
    if (answer.ok && to) {
      dropKept(keep)
      leaving = true
      return window.location.assign(to as string) // stays busy until the page is gone
    }
    const other = !answer.ok && !open && answer.status === 403 && answer.message === OTHER_PAGE
    const refused = !answer.ok && !open && !other && (answer.status === 401 || answer.status === 403)
    const state = refused ? await sessionState() : 'down'
    const ended = state === 'ended'
    busy.current = false
    setSending(false)
    setLocked(false)
    if (answer.ok) {
      if (clear) empty(el, data)
      else markStored(el, data)
      keepNow(el)
      const words = (reply && (await answer.res.json().catch(() => null))?.message) || (said ?? text.form.saved)
      if (typeof reply === 'function') reply(words)
      else setDone(words)
      return router.refresh()
    }
    if (answer.saved) {
      markStored(el, data)
      keepNow(el)
    }
    // Made for somebody else, says the server: closed, also where the browser holds no mark. (A 401 can be the database, for the right person.)
    if (other && page) page.old = true
    if (other || (state === 'other' && answer.status === 401)) return setProblem({ message: text.form.otherSession })
    // Somebody is signed in, so this 403 is about something else: the storage, a filter of the network, a rule. The page stays open.
    if (state === 'other' && answer.message !== text.form.failed) return setProblem({ message: answer.message })
    if (refused && !ended) return setProblem({ message: text.form.notNow })
    if (ended) {
      const signIn = signInPath(window.location.pathname + window.location.search)
      return changed(el).size ? setProblem({ message: text.form.signedOut, signIn }) : window.location.assign(signIn)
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
    <form ref={form} method="post" autoComplete={open ? undefined : 'off'} onSubmit={submit} onInput={(event) => keepNow(event.currentTarget)}>
      {keep ? <div role="status">{back ? <p>{backSays}</p> : null}</div> : null}
      <Signed value={!open}>
        <Place value={keep}>
          <Errors value={errors}>
            <Shut value={shut}>
              <div inert={locked} style={locked ? { opacity: 0.7 } : undefined}>
                {children}
              </div>
            </Shut>
          </Errors>
        </Place>
      </Signed>
      <div role="alert">
        {problem ? (
          <p>
            <span>{problem.message}</span>{' '}
            {/* A signed-in form keeps its text, so signing in happens in another tab. `noopener`: that one gets no copy of what this one keeps. */}
            {problem.signIn ? open ? <a href={problem.signIn}>{text.signIn.title}</a> : <a href={problem.signIn} target="_blank" rel="noopener">{text.form.signInTab}</a> : null}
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
  count?: { max: number; of: (value: string) => number } // shows how much of the limit is used (textarea); `run` refuses more
  inputMode?: 'numeric'
  autoComplete?: string
  children?: ReactNode // the options of a select
}

// A label, its control, and its hint and error tied to it.
export const Field = ({ name, label, hint, type = 'text', value = '', checked, count, children, ...rest }: FieldProps) => {
  const error = useContext(Errors)[name]
  const signed = useContext(Signed)
  const place = useContext(Place)
  const shut = useContext(Shut) // its text can still be copied
  const early = !useReady() && type === 'textarea' && value !== '' // React puts the saved text back into such a box when it starts
  const [typed, setTyped] = useState(value) // of a counted field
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
      setTyped(field.value)
    }
    stored.set(field, next)
  }, [value, checked])
  // What this person typed here before. Not over something typed before the scripts were ready.
  useEffect(() => {
    const field = control.current
    if (!field) return
    const kept = place && !isTick(field) && type !== 'password' && type !== 'file' && !isChanged(field) ? typedAt(page, place)[name] : undefined
    if (kept !== undefined) {
      const before = field.value
      field.value = kept
      if ('options' in field && field.selectedIndex < 0) field.value = before // no such choice any more
    }
    setTyped(field.value)
    // The event comes before the form is empty.
    const emptied = () => queueMicrotask(() => setTyped(field.value))
    field.form?.addEventListener('reset', emptied)
    return () => field.form?.removeEventListener('reset', emptied)
  }, [name, place, type])
  const described = [hint && `${id}h`, count && `${id}m`, error && `${id}e`].filter(Boolean).join(' ') || undefined
  const common = { ...rest, autoComplete: signed && type !== 'password' ? 'off' : rest.autoComplete, id, name, 'aria-describedby': described, 'aria-invalid': error ? true : undefined }
  const size = { display: 'block', width: '100%', maxWidth: '30em', boxSizing: 'border-box' } as const
  return (
    <div style={{ margin: '1em 0' }}>
      {type === 'checkbox' ? <input {...common} ref={ref} type="checkbox" autoComplete="off" defaultChecked={checked} disabled={shut} /> : null} <label htmlFor={id}>{label}</label>
      {type === 'textarea' ? <textarea {...common} ref={ref} rows={5} defaultValue={value} readOnly={early || shut} style={early ? { ...size, opacity: 0.7 } : size} onInput={(event) => setTyped(event.currentTarget.value)} /> : null}
      {type === 'select' ? (
        <select {...common} ref={ref} defaultValue={value} disabled={shut} style={size}>
          {children}
        </select>
      ) : null}
      {type === 'checkbox' || type === 'textarea' || type === 'select' ? null : (
        <input {...common} ref={ref} type={type} defaultValue={type === 'password' ? undefined : value} readOnly={shut} disabled={shut && type === 'file'} style={size} />
      )}
      {hint ? <div id={`${id}h`}>{hint}</div> : null}
      {/* Only the limit is tied to the field: a number that changes at every key must not be read out. */}
      {count ? (
        <div>
          <span>{text.form.used(count.of(typed))}</span> <span id={`${id}m`}>{text.form.atMost(count.max)}</span>
        </div>
      ) : null}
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
