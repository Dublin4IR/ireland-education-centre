'use client'

import { useRouter } from 'next/navigation'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { phoneError } from '../../../../accounts/rules'
import { ENGLISH, isListed, LONG, OTHER_TEST, PAYMENT, readAnswers, TEST_NAMES, testName, type Answers } from '../../../../applications/answers'
import { MAX_BYTES } from '../../../../documents/limits'
import { messageError } from '../../../../messages/rules'
import { loginOf, signedIn } from '../../../../typed'
import { BirthDateBoxes, typedDay } from './BirthDateBoxes'
import { answerOf, call, dropKept, Errors, Field, Form, forStudent, isMine, leaveHere, NotIfSent, Trap, type Answer } from './Form'
import { clockIn, dayIn, timeIn, useZone, ZoneNote } from './Time'
import { forget, nextFor, recall, remember, STAFF_ONLY, withNext } from './next'
import { text } from './text'

// The forms of the account pages. Each sends JSON to one endpoint of openapi.json.

const f = text.fields
// Signing in or out ends what this browser remembered for someone who signed up (next.ts).
const andForget = async (doing: Promise<Answer>): Promise<Answer> => {
  const answer = await doing
  if (answer.ok) forget()
  return answer
}
// Somebody signed in here for certain. The page that follows may be one of the public site, which looks at nothing that is kept here.
const cameIn = (answer: Record<string, unknown>) => {
  const user = answer.user as ({ id?: string; kind?: string } & Parameters<typeof loginOf>[0]) | undefined
  signedIn(user?.id ?? '', loginOf(user)) // the answer was cut: somebody, and that ends the pages of whoever was here before
  return user
}
const andLeave = async (doing: Promise<Answer>): Promise<Answer> => {
  const answer = await doing
  if (answer.ok) leaveHere()
  return answer
}
const ticked = (data: FormData, name: string) => data.get(name) === 'on'
const CurrentPassword = () => <Field name="currentPassword" label={f.currentPassword} type="password" autoComplete="current-password" required />
// The limits of src/accounts/rules.ts, so the browser says it before a try is counted.
const newPassword = { type: 'password', autoComplete: 'new-password', required: true, minLength: 12, maxLength: 200 } as const
const Email = ({ label = f.email }: { label?: string }) => <Field name="email" label={label} type="email" autoComplete="email" maxLength={254} required />
const Options = ({ of }: { of: Record<string, string> }) => (
  <>
    <option value="">{f.choose}</option>
    {Object.entries(of).map(([value, label]) => (
      <option key={value} value={value}>
        {label}
      </option>
    ))}
  </>
)

// ---- Without signing in ----

const BirthDate = () => <BirthDateBoxes error={useContext(Errors).dateOfBirth} hint={text.signUp.ageHint} signUp />

// `privacy`: the address of the privacy notice, when there is one.
export const SignUpForm = ({ next, privacy }: { next: string; privacy?: string }) => {
  const [email, setEmail] = useState('') // where the email went. Only on this page, never in an address
  return (
    <Form
      open
      button={text.signUp.button}
      onError={<p>{text.signUp.passwordAgain}</p>}
      run={async (d) => {
        setEmail(String(d.get('email')).trim())
        const answer = await call('/accounts/sign-up', {
          name: d.get('name'),
          email: d.get('email'),
          dateOfBirth: typedDay((name) => d.get(name)),
          password: d.get('password'),
          privacyNotice: ticked(d, 'privacyNotice'),
          marketingConsent: ticked(d, 'marketingConsent'),
          website: d.get('website'),
        })
        if (answer.ok) remember(next)
        return answer
      }}
      after={
        <>
          <h2>{text.signUp.sentTitle}</h2>
          <p style={{ overflowWrap: 'anywhere' }}>{text.signUp.sent(email)}</p>
          <p>
            <a href={withNext('/account/sign-up', next)}>{text.signUp.wrong}</a>
          </p>
          <p>
            <a href="/account/confirm">{text.signUp.again}</a>
          </p>
        </>
      }
    >
      <Field name="name" label={f.name} autoComplete="name" maxLength={100} required />
      <Email />
      <BirthDate />
      <Field name="password" label={f.password} hint={f.passwordHint} {...newPassword} />
      <Field name="privacyNotice" label={text.signUp.privacy} type="checkbox" required
        hint={privacy && <a href={privacy} target="_blank" rel="noreferrer">{text.signUp.readPrivacy}</a>} />
      <Field name="marketingConsent" label={f.marketing} type="checkbox" />
      <Trap />
    </Form>
  )
}

const emailForm = (path: string, button: string, sent: string) => {
  const EmailForm = () => (
    <Form open button={button} run={(d) => call(path, { email: d.get('email'), website: d.get('website') })} after={<p>{sent}</p>}>
      <Email />
      <Trap />
    </Form>
  )
  return EmailForm
}
export const ResendForm = emailForm('/accounts/resend-confirmation', text.confirm.resend, text.confirm.sent)
export const ForgotForm = emailForm('/accounts/forgot-password', text.forgot.button, text.forgot.sent)

// The three below act on the button only: mail scanners open the links too.
export const ConfirmForm = ({ token }: { token: string }) => {
  const [badLink, setBadLink] = useState(false)
  const run = async (d: FormData) => {
    const answer = await call('/accounts/confirm', { token, password: d.get('password') })
    setBadLink(!answer.ok && answer.status === 400 && !Object.keys(answer.errors).length)
    return answer
  }
  return (
    <Form open lost={text.confirm.lost} button={text.confirm.button} run={run} onError={badLink && <p><a href="/account/sign-in">{text.signIn.title}</a></p>} go={() => withNext('/account/sign-in?done=confirmed', recall())}>
      <Field name="password" label={f.password} type="password" autoComplete="current-password" required />
    </Form>
  )
}
// Payload's own words for a link that was used, is too old or was never one.
const BAD_RESET = 'Token is either invalid or has expired.'
const reset = async (token: string, password: unknown): Promise<Answer> => {
  const answer = await call('/accounts/reset-password', { token, password })
  return !answer.ok && answer.message === BAD_RESET ? { ...answer, message: text.reset.badLink } : answer
}
export const ResetForm = ({ token }: { token: string }) => (
  <Form open lost={text.reset.lost} button={text.reset.button} run={(d) => andForget(reset(token, d.get('password')))} go={(answer) => (cameIn(answer), '/account')}>
    <Field name="password" label={f.newPassword} hint={f.passwordHint} {...newPassword} />
  </Form>
)
export const ConfirmEmailForm = ({ token }: { token: string }) => (
  <Form
    open
    lost={text.confirmChange.lost}
    button={text.confirmChange.button}
    run={(d) => call('/accounts/confirm-email-change', { token, password: d.get('password') })}
    after={
      <>
        <p>{text.confirmChange.done}</p>
        <p>
          <a href="/account">{text.confirmChange.toSignIn}</a>
        </p>
      </>
    }
  >
    <Field name="password" label={f.password} type="password" autoComplete="current-password" required />
  </Form>
)

// The server gives one answer for a wrong password, an unknown address, a locked account and one not confirmed, so the
// two sentences below are there for each of them. Too many tries is another answer, with a wait of its own (an hour), so the
// 10 minutes are not said beside it.
export const SignInForm = ({ next }: { next: string }) => {
  const [hour, setHour] = useState(false)
  const run = async (d: FormData) => {
    const answer = await andForget(call('/accounts/login', { email: d.get('email'), password: d.get('password') }))
    setHour(!answer.ok && answer.status === 429)
    return answer
  }
  return (
    <Form
      open
      button={text.signIn.button}
      run={run}
      go={(answer) => nextFor(cameIn(answer)?.kind, next)}
      onError={
        <>
          {hour ? null : <p>{text.signIn.paused}</p>}
          <p>
            {text.signIn.confirmed} <a href="/account/confirm">{text.signIn.resend}</a>
          </p>
        </>
      }
    >
      <Email />
      <Field name="password" label={f.password} type="password" autoComplete="current-password" required />
    </Form>
  )
}

// ---- Profile ----

export const SignOut = ({ everywhere }: { everywhere?: boolean }) => (
  <Form
    button={everywhere ? text.profile.signOutAll : text.profile.signOut}
    run={() => {
      forget()
      const signOut = async (): Promise<Answer> => {
        const answer = await call(`/accounts/logout${everywhere ? '?allSessions=true' : ''}`, {})
        if (answer.ok || answer.status !== 400) return answer
        // There was no session any more. Fine for this device; for all of them, the person has to sign in to end the others.
        return everywhere ? { ...answer, status: 401 } : { ok: true, res: Response.json({}) }
      }
      return andLeave(signOut())
    }}
    // From the page for somebody who opened /admin: on to the staff sign-in.
    go={() => (window.location.pathname === STAFF_ONLY ? '/admin' : '/account/sign-in?done=signed-out')}
  />
)

export type Profile = { id: string; name: string; phone: string; country: string; levelWanted: string; intakeWanted: string; marketingConsent: boolean }
export const ProfileForm = ({ id, name, phone, country, levelWanted, intakeWanted, marketingConsent }: Profile) => (
  <Form
    warn
    keep="profile"
    button={text.profile.save}
    run={(d, _, changed) => {
      const all = {
        name: d.get('name'),
        phone: d.get('phone'),
        country: d.get('country'),
        levelWanted: d.get('levelWanted') || null,
        intakeWanted: d.get('intakeWanted'),
        marketingConsent: ticked(d, 'marketingConsent'),
      }
      const wrong = changed.has('phone') && phoneError(all.phone)
      if (wrong) return Promise.resolve(refused('phone', wrong))
      // Only what was changed here: an old tab must not bring back a consent that was withdrawn in another one.
      const body = Object.entries(all).filter(([name]) => changed.has(name))
      return body.length ? call(`/accounts/${id}`, Object.fromEntries(body), 'PATCH') : null
    }}
  >
    <Field name="name" label={f.name} value={name} autoComplete="name" maxLength={100} required />
    <Field name="phone" label={f.phone} value={phone} type="tel" autoComplete="tel" />
    <Field name="country" label={f.country} value={country} autoComplete="country-name" maxLength={100} />
    <Field name="levelWanted" label={f.levelWanted} value={levelWanted} type="select">
      <Options of={text.levels} />
    </Field>
    <Field name="intakeWanted" label={f.intakeWanted} hint={f.intakeHint} value={intakeWanted} maxLength={50} />
    <Field name="marketingConsent" label={f.marketing} type="checkbox" checked={marketingConsent} />
  </Form>
)

export const EmailForm = () => (
  <Form
    button={text.profile.changeEmail}
    run={(d) => call('/accounts/change-email', { email: d.get('email'), currentPassword: d.get('currentPassword') })}
    said={text.profile.emailSent}
    clear
  >
    <Email label={f.newEmail} />
    <CurrentPassword />
  </Form>
)

export const PasswordForm = () => (
  <Form
    button={text.profile.changePassword}
    run={(d) => call('/accounts/change-password', { currentPassword: d.get('currentPassword'), newPassword: d.get('newPassword') })}
    said={text.profile.passwordChanged}
  >
    <CurrentPassword />
    <Field name="newPassword" label={f.newPassword} hint={text.profile.passwordHint} {...newPassword} />
  </Form>
)

// The endpoint wants the password in a POST, so a link cannot do it.
export const DownloadForm = () => (
  <Form
    button={text.profile.downloadButton}
    said={text.profile.downloaded}
    run={async (d): Promise<Answer> => {
      const answer = await call('/accounts/export', { format: d.get('format'), currentPassword: d.get('currentPassword') })
      const file = answer.ok ? await answer.res.blob().catch(() => null) : null
      // Some rare mixes of letters make the PDF fail, never the JSON (T1-33).
      if (!answer.ok) return answer.status === 500 && d.get('format') === 'pdf' ? { ...answer, message: text.profile.pdfFailed } : answer
      if (!file) return { ok: false, status: 0, message: text.form.network, errors: {} }
      const url = URL.createObjectURL(file)
      const link = Object.assign(document.createElement('a'), { href: url, download: `iec-my-data.${d.get('format')}` })
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      return answer
    }}
  >
    <Field name="format" label={text.profile.format} type="select" value="pdf">
      <option value="pdf">{text.profile.pdf}</option>
      <option value="json">{text.profile.json}</option>
    </Field>
    <CurrentPassword />
  </Form>
)

// `ask`: the question before it goes; the company pages have their own.
export const DeleteAccountForm = ({ ask = text.profile.removeAsk }: { ask?: string }) => (
  <Form
    button={text.profile.removeButton}
    ask={() => ask}
    run={(d) => andLeave(andForget(call('/accounts/delete', { currentPassword: d.get('currentPassword') })))}
    go="/account/sign-in?done=account-deleted"
  >
    <CurrentPassword />
  </Form>
)

// ---- Saved items ----

export type Item = { kind: 'course' | 'scholarship'; id: string; title: string }
export const SaveForm = ({ kind, id, title }: Item) => (
  <Form button={text.saved.save} about={title} run={() => call('/saved-items/save', { [kind]: id })} go="/account/saved?done=item-saved" />
)
export const RemoveForm = ({ kind, id, title }: Item) => (
  <Form button={text.saved.remove} about={title} run={() => call('/saved-items/unsave', { [kind]: id })} go="/account/saved?done=removed" />
)

// ---- Applications ----

export const StartForm = ({ intakes }: { intakes: { id: string; label: string }[] }) => (
  <Form
    button={text.start.button}
    run={(d) => call('/applications/start', { offering: d.get('offering') })}
    go={(answer) => `/account/applications/${answer.id}?done=started`}
  >
    <fieldset>
      <legend>{text.start.choose}</legend>
      {intakes.map(({ id, label }) => (
        <p key={id}>
          <label>
            <input type="radio" name="offering" value={id} autoComplete="off" required defaultChecked={intakes.length === 1} /> {label}
          </label>
        </p>
      ))}
    </fieldset>
  </Form>
)

const placeOf = (application: string) => `application/${application}`

// What is not a number goes as it was typed, so that the endpoint answers for that field.
const yearOf = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value) : value)

export const AnswersForm = ({ id, answers }: { id: string; answers: Answers }) => {
  const router = useRouter()
  const ask = (name: keyof Answers, more: Partial<Parameters<typeof Field>[0]> = {}) => (
    <Field name={name} label={text.questions[name]} hint={text.questionHints[name]} value={String(answers[name] ?? '')} {...more} />
  )
  const name = answers.englishTestName ?? ''
  const big = { type: 'textarea', count: { max: LONG, of: (value: string) => value.trim().length } } as const
  // `shown`: every answer on the page, when it is to be sent. The server compares them with the stored ones.
  const saveAndSend = async (mine: object, shown: object | false): Promise<Answer> => {
    if (Object.keys(mine).length) {
      const saved = await call(`/applications/${id}/answers`, { answers: mine })
      if (!saved.ok && saved.errors.englishTest) router.refresh() // another tab said there is no test: show that
      if (!saved.ok || !shown) return saved
    }
    const sent = await call(`/applications/${id}/send`, { answers: shown })
    if (sent.ok) return sent
    const unknown = sent.status === 0 || sent.status >= 500
    if (sent.status !== 0) router.refresh() // without a connection Next would leave the page
    return { ...sent, saved: true, message: unknown ? text.applications.savedSentUnknown : `${text.applications.savedNotSent} ${sent.message}` }
  }
  return (
    <Form
      warn
      keep={placeOf(id)}
      button={text.applications.save}
      second={{ value: 'send', label: text.applications.send }}
      ask={(pressed) => (pressed === 'send' ? text.applications.sendAsk : undefined)}
      said={text.applications.answersSaved}
      go={(_, pressed) => (pressed === 'send' ? `/account/applications/${id}?done=sent` : undefined)}
      run={(d, pressed, changed) => {
        const { englishTestOther, ...typed } = Object.fromEntries(d) as Record<string, string>
        // One answer in two boxes: a name of the list, or the one typed for "Another test".
        const other = typed.englishTestName === OTHER_TEST
        if (other) typed.englishTestName = englishTestOther
        const all: Record<string, unknown> = { ...typed, qualificationYear: yearOf(typed.qualificationYear) }
        // Only what was changed here: another tab may have saved the rest since.
        const mine = Object.fromEntries(Object.entries(all).filter(([name]) => changed.has(name) || (name === 'englishTestName' && changed.has('englishTestOther'))))
        if (!changed.size && pressed !== 'send') return null
        // The endpoint leaves these two out without a test taken, and says nothing.
        const noTest = typed.englishTest !== 'taken' && (other || typed.englishTestName || englishTestOther.trim() || typed.englishTestScore.trim())
        const errors = { ...readAnswers({ englishTest: typed.englishTest, ...mine }, { englishTestName: typed.englishTestName, englishTestScore: typed.englishTestScore.trim() }).errors, ...(noTest && { englishTest: text.applications.testOrNot }) } as Record<string, string>
        if (!noTest && other === !englishTestOther.trim()) errors.englishTestOther = other ? text.applications.nameTheTest : text.applications.notAnother
        else if (other && errors.englishTestName) {
          errors.englishTestOther = errors.englishTestName
          delete errors.englishTestName
        }
        if (Object.keys(errors).length) return Promise.resolve({ ok: false, status: 400, message: text.form.check, errors })
        return saveAndSend(mine, pressed === 'send' && all)
      }}
    >
      {ask('nationality')}
      {ask('qualification')}
      {ask('qualificationGrade')}
      {ask('qualificationYear', { inputMode: 'numeric' })}
      {ask('englishTest', { type: 'select', children: <Options of={text.english satisfies Record<(typeof ENGLISH)[number], string>} /> })}
      {ask('englishTestName', {
        type: 'select',
        value: name && (isListed(name) ? testName(name) : OTHER_TEST),
        children: <Options of={{ ...Object.fromEntries(TEST_NAMES.map((test) => [test, test])), [OTHER_TEST]: text.applications.anotherTest }} />,
      })}
      <Field name="englishTestOther" label={text.applications.otherName} hint={text.applications.otherHint} value={isListed(name) ? '' : name} />
      {ask('englishTestScore')}
      {ask('workExperience', big)}
      {ask('studyGaps', big)}
      {ask('payment', { type: 'select', children: <Options of={text.payment satisfies Record<(typeof PAYMENT)[number], string>} /> })}
      {ask('note', big)}
    </Form>
  )
}

export const DeleteDraftForm = ({ id }: { id: string }) => (
  <Form
    button={text.applications.remove}
    ask={() => text.applications.removeAsk}
    run={async () => {
      const answer = await call(`/applications/${id}/delete`, {})
      if (answer.ok) dropKept(placeOf(id))
      return answer
    }}
    go="/account/applications?done=draft-deleted"
  />
)

// ---- Consultations ----

type Slot = { id: string; startsAt: string }
const daysOf = (slots: Slot[], zone: string) => {
  const days = new Map<string, Slot[]>()
  // Two Advisers can be free at one moment: the student sees that time once, and the other one if the first is taken.
  for (const slot of slots.filter((s, i) => s.startsAt !== slots[i - 1]?.startsAt)) {
    const day = dayIn(zone, slot.startsAt)
    days.set(day, [...(days.get(day) ?? []), slot])
  }
  return days
}

// To look at only, for a student who has a booking and thinks of another time.
export const FreeTimes = ({ slots }: { slots: Slot[] }) => {
  const zone = useZone()
  return (
    <ul>
      {[...daysOf(slots, zone)].map(([day, times]) => (
        <li key={day}>{`${day}: ${times.map(({ startsAt }) => clockIn(zone, startsAt)).join(', ')}`}</li>
      ))}
    </ul>
  )
}

export const BookForm = ({ slots }: { slots: Slot[] }) => {
  const router = useRouter()
  const zone = useZone()
  const days = daysOf(slots, zone)
  return (
    <>
      <ZoneNote />
      <Form
        button={text.consultations.button}
        run={async (d) => {
          const answer = await call('/consultation-slots/book', { slot: d.get('slot') })
          if (!answer.ok && answer.status === 409) router.refresh() // taken: show what is still free
          return answer
        }}
        go="/account/consultations?done=booked"
      >
        <Field name="slot" label={text.consultations.free} type="select" required>
          <option value="">{text.consultations.chooseTime}</option>
          {[...days].map(([day, times]) => (
            <optgroup key={day} label={day}>
              {times.map(({ id, startsAt }) => (
                <option key={id} value={id}>
                  {timeIn(zone, startsAt)}
                </option>
              ))}
            </optgroup>
          ))}
        </Field>
      </Form>
    </>
  )
}

export const CancelForm = ({ slot }: { slot: string }) => {
  const router = useRouter()
  return (
    <Form
      button={text.consultations.cancel}
      ask={() => text.consultations.cancelAsk}
      run={async () => {
        const answer = await call('/consultation-slots/cancel', { slot })
        if (!answer.ok && answer.status === 409) router.refresh() // cancelled by IEC, or started: show that
        return answer
      }}
      go="/account/consultations?done=cancelled"
    />
  )
}

// ---- Messages ----

// `newest`: the student's own newest message on the page.
export const MessageForm = ({ max, newest }: { max: number; newest?: string }) => (
  <Form
    warn
    keep="message"
    back={text.messages.kept}
    clear
    button={text.messages.send}
    said={text.messages.sent}
    run={async (d) => {
      const body = d.get('body')
      const wrong = messageError(body)
      return wrong ? refused('body', wrong) : call('/messages/send', { body })
    }}
  >
    <NotIfSent place="message" newest={newest} />
    <Field name="body" label={text.messages.body} type="textarea" count={{ max, of: (value) => value.length }} required />
  </Form>
)

// Up to the newest message on the page, so one that came in meanwhile stays unread. If it fails, they stay unread too.
export const MarkRead = ({ upTo }: { upTo: string }): ReactNode => {
  useEffect(() => {
    if (isMine()) void call('/messages/read', { upTo })
  }, [upTo])
  return null
}

// ---- Documents ----

const d = text.documents
const refused = (path: string, message: string): Answer => ({ ok: false, status: 400, message: text.form.check, errors: { [path]: message } })

// Three steps (doc 06 4.2): a link from us, the file straight to the storage, then the row. The stored name is random, so a
// name like "passport-firstname.pdf" never becomes a storage key; the real name is kept for the student to see.
const upload = async (data: FormData): Promise<Answer> => {
  const file = data.get('file')
  if (!(file instanceof File) || !file.size) return refused('file', d.noFile)
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return refused('file', d.pdfOnly)
  if (file.size > MAX_BYTES) return refused('file', d.tooBig)
  const link = await call('/storage-s3-generate-signed-url', { collectionSlug: 'student-documents', filename: 'upload.pdf', mimeType: 'application/pdf', filesize: file.size, application: data.get('application'), docType: data.get('docType') }) // the server picks the name, and says now if there is no room
  if (!link.ok) return link
  const signed = (await link.res.json()) as { url: string; filename: string; clientUploadContext: unknown }
  // The browser sets the length itself; the type is the one the link was signed for.
  const sent = await fetch(signed.url, { method: 'PUT', headers: { 'content-type': 'application/pdf', 'if-none-match': '*' }, body: file }).catch(() => null)
  if (!sent?.ok) return { ok: false, status: sent?.status ?? 0, message: d.sendFailed, errors: {} }
  const form = new FormData()
  form.append('file', JSON.stringify({ filename: signed.filename, mimeType: 'application/pdf', size: file.size, clientUploadContext: signed.clientUploadContext }))
  form.append('_payload', JSON.stringify({ application: data.get('application'), docType: data.get('docType'), originalName: file.name }))
  return answerOf(await fetch('/api/student-documents', { method: 'POST', headers: forStudent(), body: form }).catch(() => null))
}

export const UploadForm = ({ applications, canProve }: { applications: { id: string; title: string }[]; canProve: boolean }) => {
  // Not the `warn` of Form: that asks about every box. Here only the file counts, and not once it was refused for good.
  const box = useRef<HTMLDivElement>(null)
  const refusedFile = useRef(false)
  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => {
      if (!refusedFile.current && box.current?.querySelector<HTMLInputElement>('input[type=file]')?.files?.length) event.preventDefault()
    }
    window.addEventListener('beforeunload', leave)
    return () => window.removeEventListener('beforeunload', leave)
  }, [])
  const run = async (data: FormData) => {
    refusedFile.current = false
    const answer = await upload(data)
    refusedFile.current = !answer.ok && [400, 404, 409, 413].includes(answer.status) // the same try can never work
    return answer
  }
  return (
    <div ref={box} onChange={() => void (refusedFile.current = false)}>
      <Form button={d.button} clear said={d.done} run={run}>
        <Field name="application" label={d.applicationField} type="select" required>
          <Options of={Object.fromEntries(applications.map((a) => [a.id, a.title]))} />
        </Field>
        <Field name="docType" label={d.kind} type="select" required hint={canProve ? undefined : d.proofLater}>
          <Options of={canProve ? d.types : Object.fromEntries(Object.entries(d.types).filter(([key]) => key !== 'enrolment_proof'))} />
        </Field>
        <Field name="file" label={d.file} hint={d.fileHint.map((line) => <div key={line}>{line}</div>)} type="file" accept="application/pdf,.pdf" required />
      </Form>
    </div>
  )
}

export const DeleteFileForm = ({ id, name }: { id: string; name: string }) => (
  <Form button={d.remove} about={name} ask={() => d.removeAsk} said={d.removed} run={() => call(`/student-documents/${id}/delete`, {})} />
)
