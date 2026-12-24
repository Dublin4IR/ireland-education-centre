'use client'

import { useRouter } from 'next/navigation'
import { useEffect, type ReactNode } from 'react'
import { ENGLISH, PAYMENT, type Answers } from '../../../../applications/answers'
import { MAX_BYTES } from '../../../../documents/limits'
import { answerOf, call, Field, Form, forStudent, Trap, type Answer } from './Form'
import { dayIn, timeIn, useZone, ZoneNote } from './Time'
import { forget, nextFor, recall, remember, withNext } from './next'
import { text } from './text'

// The forms of the account pages. Each sends JSON to one endpoint of openapi.json.

const f = text.fields
// Signing in or out ends what this browser remembered for someone who signed up (next.ts).
const andForget = async (doing: Promise<Answer>): Promise<Answer> => {
  const answer = await doing
  if (answer.ok) forget()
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

// `privacy`: the address of the privacy notice, when there is one.
export const SignUpForm = ({ next, privacy }: { next: string; privacy?: string }) => (
  <Form
    open
    button={text.signUp.button}
    run={async (d) => {
      const answer = await call('/accounts/sign-up', {
        name: d.get('name'),
        email: d.get('email'),
        dateOfBirth: d.get('dateOfBirth'),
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
        <p>{text.signUp.sent}</p>
        <p>
          <a href="/account/confirm">{text.signUp.again}</a>
        </p>
      </>
    }
  >
    <Field name="name" label={f.name} autoComplete="name" maxLength={100} required />
    <Email />
    <Field name="dateOfBirth" label={f.dateOfBirth} hint={text.signUp.ageHint} type="date" autoComplete="bday" required />
    <Field name="password" label={f.password} hint={f.passwordHint} {...newPassword} />
    <Field name="privacyNotice" label={text.signUp.privacy} type="checkbox" required
      hint={privacy && <a href={privacy} target="_blank" rel="noreferrer">{text.signUp.readPrivacy}</a>} />
    <Field name="marketingConsent" label={f.marketing} type="checkbox" />
    <Trap />
  </Form>
)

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
export const ConfirmForm = ({ token }: { token: string }) => (
  <Form open lost={text.confirm.lost} button={text.confirm.button} run={(d) => call('/accounts/confirm', { token, password: d.get('password') })} go={() => withNext('/account/sign-in?done=confirmed', recall())}>
    <Field name="password" label={f.password} type="password" autoComplete="current-password" required />
  </Form>
)
export const ResetForm = ({ token }: { token: string }) => (
  <Form open lost={text.reset.lost} button={text.reset.button} run={(d) => andForget(call('/accounts/reset-password', { token, password: d.get('password') }))} go="/account">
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
// two sentences below are always there.
export const SignInForm = ({ next }: { next: string }) => (
  <Form
    open
    button={text.signIn.button}
    run={(d) => andForget(call('/accounts/login', { email: d.get('email'), password: d.get('password') }))}
    go={(answer) => nextFor((answer.user as { kind?: string } | undefined)?.kind, next)}
    onError={
      <>
        <p>{text.signIn.paused}</p>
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

// ---- Profile ----

export const SignOut = ({ everywhere }: { everywhere?: boolean }) => (
  <Form
    button={everywhere ? text.profile.signOutAll : text.profile.signOut}
    run={async (): Promise<Answer> => {
      forget()
      const answer = await call(`/accounts/logout${everywhere ? '?allSessions=true' : ''}`, {})
      if (answer.ok || answer.status !== 400) return answer
      // There was no session any more. Fine for this device; for all of them, the person has to sign in to end the others.
      return everywhere ? { ...answer, status: 401 } : { ok: true, res: Response.json({}) }
    }}
    go="/account/sign-in?done=signed-out"
  />
)

export type Profile = { id: string; name: string; phone: string; country: string; levelWanted: string; intakeWanted: string; marketingConsent: boolean }
export const ProfileForm = ({ id, name, phone, country, levelWanted, intakeWanted, marketingConsent }: Profile) => (
  <Form
    warn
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
      // Only what was changed here: an old tab must not bring back a consent that was withdrawn in another one.
      const body = Object.entries(all).filter(([name]) => changed.has(name))
      return body.length ? call(`/accounts/${id}`, Object.fromEntries(body), 'PATCH') : null
    }}
  >
    <Field name="name" label={f.name} value={name} autoComplete="name" maxLength={100} required />
    <Field name="phone" label={f.phone} value={phone} type="tel" autoComplete="tel" maxLength={40} />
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
    run={(d) => andForget(call('/accounts/delete', { currentPassword: d.get('currentPassword') }))}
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

// What is not a number goes as it was typed, so that the endpoint answers for that field.
const yearOf = (value: string) => (/^\d+$/.test(value.trim()) ? Number(value) : value)

export const AnswersForm = ({ id, answers }: { id: string; answers: Answers }) => {
  const router = useRouter()
  const ask = (name: keyof Answers, more: Partial<Parameters<typeof Field>[0]> = {}) => (
    <Field name={name} label={text.questions[name]} hint={text.questionHints[name]} value={String(answers[name] ?? '')} {...more} />
  )
  return (
    <Form
      warn
      button={text.applications.save}
      second={{ value: 'send', label: text.applications.send }}
      ask={(pressed) => (pressed === 'send' ? text.applications.sendAsk : undefined)}
      said={text.applications.answersSaved}
      go={(_, pressed) => (pressed === 'send' ? `/account/applications/${id}?done=sent` : undefined)}
      run={async (d, pressed) => {
        const all = Object.fromEntries(d) as Record<string, string>
        // The endpoint leaves these two out without a test taken, and says nothing.
        if (all.englishTest !== 'taken' && (all.englishTestName.trim() || all.englishTestScore.trim())) {
          return { ok: false, status: 400, message: text.form.check, errors: { englishTest: text.applications.testOrNot } }
        }
        const saved = await call(`/applications/${id}/answers`, { answers: { ...all, qualificationYear: yearOf(all.qualificationYear) } })
        if (!saved.ok || pressed !== 'send') return saved
        const sent = await call(`/applications/${id}/send`, {})
        if (sent.ok) return sent
        const unknown = sent.status === 0 || sent.status >= 500
        if (sent.status !== 0) router.refresh() // without a connection Next would leave the page
        return { ...sent, saved: true, message: unknown ? text.applications.savedSentUnknown : `${text.applications.savedNotSent} ${sent.message}` }
      }}
    >
      {ask('nationality', { maxLength: 100 })}
      {ask('qualification', { maxLength: 200 })}
      {ask('qualificationGrade', { maxLength: 100 })}
      {ask('qualificationYear', { maxLength: 4, inputMode: 'numeric' })}
      {ask('englishTest', { type: 'select', children: <Options of={text.english satisfies Record<(typeof ENGLISH)[number], string>} /> })}
      {ask('englishTestName', { maxLength: 100 })}
      {ask('englishTestScore', { maxLength: 50 })}
      {ask('workExperience', { type: 'textarea', maxLength: 2000 })}
      {ask('studyGaps', { type: 'textarea', maxLength: 2000 })}
      {ask('payment', { type: 'select', children: <Options of={text.payment satisfies Record<(typeof PAYMENT)[number], string>} /> })}
      {ask('note', { type: 'textarea', maxLength: 2000 })}
    </Form>
  )
}

export const DeleteDraftForm = ({ id }: { id: string }) => (
  <Form button={text.applications.remove} ask={() => text.applications.removeAsk} run={() => call(`/applications/${id}/delete`, {})} go="/account/applications?done=draft-deleted" />
)

// ---- Consultations ----

export const BookForm = ({ slots }: { slots: { id: string; startsAt: string }[] }) => {
  const router = useRouter()
  const zone = useZone()
  const days = new Map<string, typeof slots>()
  // Two Advisers can be free at one moment: the student sees that time once, and the other one if the first is taken.
  for (const slot of slots.filter((s, i) => s.startsAt !== slots[i - 1]?.startsAt)) {
    const day = dayIn(zone, slot.startsAt)
    days.set(day, [...(days.get(day) ?? []), slot])
  }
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

export const CancelForm = ({ slot }: { slot: string }) => (
  <Form button={text.consultations.cancel} ask={() => text.consultations.cancelAsk} run={() => call('/consultation-slots/cancel', { slot })} go="/account/consultations?done=cancelled" />
)

// ---- Messages ----

export const MessageForm = ({ max }: { max: number }) => (
  <Form warn clear button={text.messages.send} said={text.messages.sent} run={(d) => call('/messages/send', { body: d.get('body') })}>
    <Field name="body" label={text.messages.body} type="textarea" maxLength={max} required />
  </Form>
)

// Up to the newest message on the page, so one that came in meanwhile stays unread. If it fails, they stay unread too.
export const MarkRead = ({ upTo }: { upTo: string }): ReactNode => {
  useEffect(() => void call('/messages/read', { upTo }), [upTo])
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
  const link = await call('/storage-s3-generate-signed-url', { collectionSlug: 'student-documents', filename: 'upload.pdf', mimeType: 'application/pdf', filesize: file.size }) // the server picks the name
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
  return (
    <Form button={d.button} clear said={d.done} run={upload}>
      <Field name="application" label={d.applicationField} type="select" required>
        <Options of={Object.fromEntries(applications.map((a) => [a.id, a.title]))} />
      </Field>
      <Field name="docType" label={d.kind} type="select" required hint={canProve ? undefined : d.proofLater}>
        <Options of={canProve ? d.types : Object.fromEntries(Object.entries(d.types).filter(([key]) => key !== 'enrolment_proof'))} />
      </Field>
      <Field name="file" label={d.file} hint={d.fileHint} type="file" accept="application/pdf,.pdf" required />
    </Form>
  )
}

export const DeleteFileForm = ({ id, name }: { id: string; name: string }) => (
  <Form button={d.remove} about={name} ask={() => d.removeAsk} said={d.removed} run={() => call(`/student-documents/${id}/delete`, {})} />
)
