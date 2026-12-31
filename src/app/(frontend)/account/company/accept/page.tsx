import { hashToken, inviteFor } from '../../../../../companies/data'
import { one, type Query } from '../../_lib/next'
import { whoIsHere } from '../../_lib/session'
import { text } from '../../_lib/text'
import { AcceptForm } from '../forms'
import { companyText as t } from '../text'

export const metadata = { title: t.accept.title }

// The page of the invite link. It only reads: mail scanners open links, so the invite is used by the button. Accepting
// signs out whoever is signed in on this browser, so the page says who that is.
export default async function AcceptPage({ searchParams }: { searchParams: Query }) {
  const token = one((await searchParams).token)
  const { payload, user } = await whoIsHere()
  const here = user?.email ?? null
  const invite = token ? await inviteFor(payload.db.drizzle, hashToken(token)) : null
  return (
    <>
      <h1>{t.accept.title}</h1>
      {!invite || !token ? (
        <>
          <p role="alert">{t.accept.bad}</p>
          <p>
            <a href="/account/sign-in">{text.signIn.title}</a>
          </p>
        </>
      ) : (
        <>
          <p style={{ overflowWrap: 'anywhere' }}>{t.accept.intro(invite.company)}</p>
          <p style={{ overflowWrap: 'anywhere' }}>
            {t.accept.address}: {invite.email}
          </p>
          {invite.is_student ? (
            <p role="alert">{t.accept.student}</p>
          ) : (
            <>
              {invite.has_account ? <p>{t.accept.hasAccount}</p> : null}
              {here ? <p style={{ overflowWrap: 'anywhere' }}>{t.accept.signedInAs(here)}</p> : null}
              <AcceptForm token={token} company={invite.company_id} hasAccount={invite.has_account} />
            </>
          )}
        </>
      )}
    </>
  )
}
