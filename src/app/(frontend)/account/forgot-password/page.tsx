import { ForgotForm } from '../_lib/forms'
import { text } from '../_lib/text'

export const metadata = { title: text.forgot.title }

export default function ForgotPasswordPage() {
  return (
    <>
      <h1>{text.forgot.title}</h1>
      <p>{text.forgot.intro}</p>
      <ForgotForm />
      <p>
        <a href="/account/sign-in">{text.forgot.back}</a>
      </p>
    </>
  )
}
