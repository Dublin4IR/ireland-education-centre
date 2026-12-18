import { hashToken, inviteFor } from '../../../../../companies/data'
import { one, type Query } from '../../_lib/next'
import { whoIsHere } from '../../_lib/session'
import { AcceptForm } from '../forms'
import { companyText as t } from '../text'

export const metadata = { title: t.accept.title }

// The page of the invite link. It only reads: mail scanners open links, so the invite is used by the button.
export default async function AcceptPage({ searchParams }: { searchParams: Query }) {
  const token = one((await searchParams).token)
  const { payload } = await whoIsHere()
  const invite = token ? await inviteFor(payload.db.drizzle, hashToken(token)) : null
  return (
    <>
      <h1>{t.accept.title}</h1>
      {!invite || !token ? (
        <p role="alert">{t.accept.bad}</p>
      ) : (
        <>
          <p style={{ overflowWrap: 'anywhere' }}>{t.accept.intro(invite.company)}</p>
          <p style={{ overflowWrap: 'anywhere' }}>
            {t.accept.address}: {invite.email}
          </p>
          {invite.has_account ? <p>{t.accept.hasAccount}</p> : null}
          <AcceptForm token={token} hasAccount={invite.has_account} />
        </>
      )}
    </>
  )
}
