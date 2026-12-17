import { ConfirmEmailForm } from '../_lib/forms'
import { one, type Query } from '../_lib/next'
import { text } from '../_lib/text'

export const metadata = { title: text.confirmChange.title }

export default async function ConfirmEmailChangePage({ searchParams }: { searchParams: Query }) {
  const token = one((await searchParams).token)
  return (
    <>
      <h1>{text.confirmChange.title}</h1>
      <p>{token ? text.confirmChange.intro : text.confirmChange.noLink}</p>
      {token ? <ConfirmEmailForm token={token} /> : null}
      <p>
        <a href="/account/profile">{text.confirmChange.toProfile}</a>
      </p>
    </>
  )
}
