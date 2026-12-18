'use client'

import { call, Field, Form } from '../_lib/Form'
import { companyText as t } from './text'

// The forms of the company pages. Each sends JSON to one endpoint of openapi.json. `open`: a refusal shows the server's
// own words (such as "the last company admin"), not the student pages' "you were signed out".

const m = t.members
const RoleOptions = () => (
  <>
    <option value="member">{m.roles.member}</option>
    <option value="company_admin">{m.roles.company_admin}</option>
  </>
)

export const InviteForm = ({ company }: { company: string }) => (
  <Form open clear button={m.inviteButton} said={m.invited} run={(d) => call('/company-members/invite', { company, email: d.get('email'), role: d.get('role') })}>
    <Field name="email" label={m.inviteEmail} type="email" autoComplete="off" maxLength={254} required />
    <Field name="role" label={m.inviteRole} type="select" value="member">
      <RoleOptions />
    </Field>
  </Form>
)

// `who`: the person's email, so a screen reader knows which row each button is about.
export const MemberActions = ({ member, who, role, joined }: { member: string; who: string; role: string; joined: boolean }) => (
  <>
    {joined ? null : <Form open button={m.resend} about={who} said={m.resent} run={() => call('/company-members/resend', { member })} />}
    <Form open button={m.setRole} about={who} said={m.roleSet} run={(d) => call('/company-members/set-role', { member, role: d.get('role') })}>
      <Field name="role" label={m.newRole} type="select" value={role === 'member' ? 'company_admin' : 'member'}>
        <RoleOptions />
      </Field>
    </Form>
    <Form open button={m.remove} about={who} said={m.removed} ask={() => m.removeAsk(who)} run={() => call('/company-members/remove', { member })} />
  </>
)

export const AcceptForm = ({ token, hasAccount }: { token: string; hasAccount: boolean }) => (
  <Form
    open
    lost={t.accept.lost}
    button={t.accept.button}
    run={(d) => call('/company-members/accept', hasAccount ? { token } : { token, name: d.get('name'), password: d.get('password') || undefined })}
    go={(answer) => (answer.signedIn ? '/account/company' : '/account/sign-in?next=%2Faccount%2Fcompany')}
  >
    {hasAccount ? null : (
      <>
        <Field name="name" label={t.accept.name} autoComplete="name" maxLength={100} required />
        <Field name="password" label={t.accept.password} hint={t.accept.passwordHint} type="password" autoComplete="new-password" minLength={12} maxLength={200} />
      </>
    )}
  </Form>
)
