'use client'

import { createContext, useContext, useState, type ReactNode } from 'react'
import { call, Field, Form } from '../_lib/Form'
import { signInPath } from '../_lib/next'
import { text } from '../_lib/text'
import { companyText as t } from './text'

// The forms of the company pages. Each sends JSON to one endpoint of openapi.json. Only the join form is `open`: the others
// say so when the login ended.

const m = t.members
const RoleOptions = () => (
  <>
    <option value="member">{m.roles.member}</option>
    <option value="company_admin">{m.roles.company_admin}</option>
  </>
)

// Above the people: the one answer of this page. Not in the form: after a removal the row is gone with it. It stays in view, because the
// form or the row that was used can be far below.
const Tell = createContext<(message: string) => void>(() => undefined)
export const Told = ({ children }: { children: ReactNode }) => {
  const [message, setMessage] = useState('')
  return (
    <>
      <p role="status" style={{ position: 'sticky', top: 0, zIndex: 1, background: 'Canvas', color: 'CanvasText' }}>{message}</p>
      <Tell value={setMessage}>{children}</Tell>
    </>
  )
}

// The line is emptied before each call: a form reports only a success there, and the last one must not stand beside a refusal.
const useTold = () => {
  const tell = useContext(Tell)
  const send = (path: string, body: object) => {
    tell('')
    return call(path, body)
  }
  return [tell, send] as const
}

export const InviteForm = ({ company }: { company: string }) => {
  const [tell, send] = useTold()
  return (
    <Form clear reply={tell} button={m.inviteButton} run={(d) => send('/company-members/invite', { company, email: d.get('email'), role: d.get('role') })}>
      <Field name="email" label={m.inviteEmail} type="email" autoComplete="off" maxLength={254} required />
      <Field name="role" label={m.inviteRole} type="select" value="member">
        <RoleOptions />
      </Field>
    </Form>
  )
}

// `who`: the person's email, so a screen reader knows which row each button is about. `you`: the row of whoever looks. What
// takes away their own role or place leads to the company home, because this page is then "not found" for them.
export const MemberActions = ({ company, member, who, role, joined, you }: { company: string; member: string; who: string; role: string; joined: boolean; you: boolean }) => {
  const [tell, send] = useTold()
  const setRole = (to: unknown) => send('/company-members/set-role', { member, role: to })
  const remove = () => send('/company-members/remove', { member })
  return you ? (
    <>
      <Form button={m.stepDown} about={who} ask={() => m.stepDownAsk} run={() => setRole('member')} go={`/account/company?member=${company}`} />
      <Form button={m.leave} about={who} ask={() => m.leaveAsk} run={remove} go={`/account/company?left=${company}`} />
    </>
  ) : (
    <>
      {joined ? null : <Form reply={tell} button={m.resend} about={who} run={() => send('/company-members/resend', { member })} />}
      <Form reply={tell} button={m.setRole} about={who} run={(d) => setRole(d.get('role'))}>
        <Field name="role" label={m.newRole} type="select" value={role === 'member' ? 'company_admin' : 'member'}>
          <RoleOptions />
        </Field>
      </Form>
      <Form reply={tell} button={m.remove} about={who} ask={() => (joined ? m.removeAsk(who) : m.removeInviteAsk(who))} run={remove} />
    </>
  )
}

// `company`: of the invite. Their page then tells them that they joined it.
export const AcceptForm = ({ token, company, hasAccount }: { token: string; company: string; hasAccount: boolean }) => {
  const [badLink, setBadLink] = useState(false)
  const joined = `/account/company?joined=${company}`
  const run = async (d: FormData) => {
    const answer = await call('/company-members/accept', hasAccount ? { token } : { token, name: d.get('name'), password: d.get('password') })
    setBadLink(!answer.ok && answer.status === 400 && !Object.keys(answer.errors).length)
    return answer
  }
  return (
    <Form open lost={t.accept.lost} button={t.accept.button} run={run} onError={badLink && <p><a href="/account/sign-in">{text.signIn.title}</a></p>} go={(answer) => (answer.signedIn ? joined : signInPath(joined))}>
      {hasAccount ? null : (
        <>
          <Field name="name" label={t.accept.name} autoComplete="name" maxLength={100} required />
          <Field name="password" label={t.accept.password} hint={t.accept.passwordHint} type="password" autoComplete="new-password" required minLength={12} maxLength={200} />
        </>
      )}
    </Form>
  )
}
