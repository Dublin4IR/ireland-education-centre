import { ResetForm } from '../_lib/forms'
import { one, type Query } from '../_lib/next'
import { text } from '../_lib/text'

export const metadata = { title: text.reset.title }

export default async function ResetPasswordPage({ searchParams }: { searchParams: Query }) {
  const token = one((await searchParams).token)
  return (
    <>
      <h1>{text.reset.title}</h1>
      <p>{token ? text.reset.intro : text.reset.noLink}</p>
      {token ? <ResetForm token={token} /> : null}
      <p>
        <a href="/account/forgot-password">{text.reset.again}</a>
      </p>
    </>
  )
}
