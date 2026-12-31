import { redirect } from 'next/navigation'
import { accountId } from '../../../../access'
import { SignInForm, SignOut } from '../_lib/forms'
import { isStudentPage, nextFor, one, safeNext, withNext, type Query } from '../_lib/next'
import { Done, Why } from '../_lib/parts'
import { isCompany, isStudent, whoIsHere } from '../_lib/session'
import { text } from '../_lib/text'

export const metadata = { title: text.signIn.title }

export default async function SignInPage({ searchParams }: { searchParams: Query }) {
  const query = await searchParams
  const next = safeNext(one(query.next))
  const { user } = await whoIsHere()
  if (isStudent(user)) redirect(nextFor('student', next))
  // The forms ask this page whether somebody is still signed in (sessionState in _lib/Form.tsx): only a redirect says yes.
  // From a link to a student page they stay, and read why it is not for them.
  if (isCompany(user) && !isStudentPage(next)) redirect(nextFor('company', next))
  return (
    <>
      <h1>{text.signIn.title}</h1>
      <Done what={one(query.done)} when={{ confirmed: true, 'signed-out': !user, 'account-deleted': !user }} />
      {user ? <p>{text.signIn.wrongKind}</p> : null}
      {isCompany(user) ? (
        <p>
          <a href="/account/company">{text.signIn.toCompany}</a>
        </p>
      ) : null}
      <p>
        {text.signIn.students} <a href="/admin">{text.signIn.staff}</a>
      </p>
      <Why next={next} />
      <SignInForm next={next} />
      <p>
        <a href="/account/forgot-password">{text.signIn.forgot}</a>
      </p>
      <p>
        <a href={withNext('/account/sign-up', next)}>{text.signIn.signUp}</a>
      </p>
      {accountId(user) ? <SignOut /> : null}
    </>
  )
}
