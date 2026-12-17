import { text as site } from '../../../site/text'
import { text } from './_lib/text'

export default function NotFound() {
  return (
    <>
      <title>{`${text.notFound.title} | ${site.siteName}`}</title>
      <h1>{text.notFound.title}</h1>
      <p>{text.notFound.line}</p>
      <p>
        <a href="/account">{text.notFound.back}</a>
      </p>
    </>
  )
}
