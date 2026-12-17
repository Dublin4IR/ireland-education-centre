import config from '@payload-config'
import { sql } from '@payloadcms/db-postgres'
import { createHash } from 'node:crypto'
import { getPayload } from 'payload'
import { TOKEN } from '../../../../../leads/rules'
import { text } from '../../../../../leads/text'
import { TokenButton } from '../../../../../leads/ui'

export const metadata = { title: text.confirm.title, referrer: 'no-referrer' as const, robots: { index: false } } // the token must not leak in a Referer header

export const dynamic = 'force-dynamic'

// Reads only: opening the link changes nothing. Whoever holds the secret may be told what the sign-up ticked.
const ticked = async (token: unknown): Promise<boolean> => {
  if (typeof token !== 'string' || !TOKEN.test(token)) return false
  const payload = await getPayload({ config })
  const hash = createHash('sha256').update(token).digest('hex')
  const { rows } = await payload.db.drizzle.execute<{ marketing_consent: boolean }>(sql`SELECT marketing_consent FROM signups WHERE unsubscribe_token_hash = ${hash}`)
  return rows[0]?.marketing_consent === true
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token, done, error } = await searchParams
  return (
    <>
      <h1>{text.confirm.title}</h1>
      {done === '1' ? (
        <p role="status">{text.confirm.done}</p>
      ) : error ? (
        <p role="alert">{text.wrongLink}</p>
      ) : typeof token === 'string' ? (
        <>
          <p>{text.confirm.intro}</p>
          {(await ticked(token)) && <p role="note">{text.confirm.marketing}</p>}
          <TokenButton action="/api/signups/confirm" token={token} button={text.confirm.button} />
        </>
      ) : (
        <p role="alert">{text.wrongLink}</p>
      )}
    </>
  )
}
