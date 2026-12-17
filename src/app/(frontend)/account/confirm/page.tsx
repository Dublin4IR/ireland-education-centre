import { ConfirmForm, ResendForm } from '../_lib/forms'
import { one, type Query } from '../_lib/next'
import { text } from '../_lib/text'

export const metadata = { title: text.confirm.title }

// Opening the link changes nothing, because mail scanners open links too. The button does it, with the password (D-188).
export default async function ConfirmPage({ searchParams }: { searchParams: Query }) {
  const token = one((await searchParams).token)
  return (
    <>
      <h1>{text.confirm.title}</h1>
      {token ? (
        <>
          <p>{text.confirm.intro}</p>
          <ConfirmForm token={token} />
          <p>
            {text.confirm.forgot} <a href="/account/sign-up">{text.confirm.signUpAgain}</a>
          </p>
        </>
      ) : (
        <p>{text.confirm.noLink}</p>
      )}
      <h2>{text.confirm.resendTitle}</h2>
      <ResendForm />
    </>
  )
}
