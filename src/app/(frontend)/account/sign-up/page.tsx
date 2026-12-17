import { SignUpForm } from '../_lib/forms'
import { text } from '../_lib/text'

export const metadata = { title: text.signUp.title }

export default function SignUpPage() {
  return (
    <>
      <h1>{text.signUp.title}</h1>
      <p>{text.signUp.intro}</p>
      <SignUpForm />
      <p>
        <a href="/account/sign-in">{text.signUp.have}</a>
      </p>
    </>
  )
}
