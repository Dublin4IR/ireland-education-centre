import { text } from '../../../../../leads/text'
import { TokenButton } from '../../../../../leads/ui'

export const metadata = { title: text.unsubscribe.title, referrer: 'no-referrer' as const, robots: { index: false } } // the token must not leak in a Referer header

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token, done, error } = await searchParams
  return (
    <>
      <h1>{text.unsubscribe.title}</h1>
      {done === '1' ? (
        <p role="status">{text.unsubscribe.done}</p>
      ) : error ? (
        <p role="alert">{text.wrongLink}</p>
      ) : typeof token === 'string' ? (
        <>
          <p>{text.unsubscribe.intro}</p>
          <TokenButton action="/api/signups/unsubscribe" token={token} button={text.unsubscribe.button} />
        </>
      ) : (
        <p role="alert">{text.wrongLink}</p>
      )}
    </>
  )
}
