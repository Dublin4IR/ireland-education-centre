import { getFooterPages } from '../../../../site/data'
import { SignUpForm } from '../_lib/forms'
import { one, safeNext, withNext, type Query } from '../_lib/next'
import { Why } from '../_lib/parts'
import { text } from '../_lib/text'

export const metadata = { title: text.signUp.title }

export default async function SignUpPage({ searchParams }: { searchParams: Query }) {
  const next = safeNext(one((await searchParams).next))
  const hasNotice = (await getFooterPages()).some((p) => p.slug === 'privacy') // published ones only
  return (
    <>
      <h1>{text.signUp.title}</h1>
      <Why next={next} />
      <p>{text.signUp.intro}</p>
      <SignUpForm next={next} privacy={hasNotice ? '/pages/privacy' : undefined} />
      <p>
        <a href={withNext('/account/sign-in', next)}>{text.signUp.have}</a>
      </p>
    </>
  )
}
