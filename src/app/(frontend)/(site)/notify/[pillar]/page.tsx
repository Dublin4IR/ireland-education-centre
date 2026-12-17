import config from '@payload-config'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import { PILLARS } from '../../../../../leads/rules'
import { text } from '../../../../../leads/text'
import { Field, Problems, Trap } from '../../../../../leads/ui'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Notify me' }

export default async function NotifyPage({
  params,
  searchParams,
}: {
  params: Promise<{ pillar: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { pillar } = await params
  if (!PILLARS.includes(pillar as never)) notFound() // only the lists that exist (doc 07 4.3)
  const query = await searchParams
  const payload = await getPayload({ config })
  const { pillars } = await payload.findGlobal({ slug: 'site-settings', select: { pillars: true }, overrideAccess: false })
  const list = pillars?.find((p) => p.pillar === pillar)?.brandName || `list ${pillar}`
  const { labels } = text.notify
  return (
    <>
      <h1>{text.notify.title(list)}</h1>
      {query.done === '1' ? (
        <p role="status">{text.notify.done}</p>
      ) : (
        <>
          <p>{text.notify.intro}</p>
          <Problems query={query} />
          <form method="post" action="/api/signups/subscribe">
            <input type="hidden" name="pillar" value={pillar} />
            <Field name="email" label={labels.email}>
              <input id="email" name="email" type="email" required maxLength={254} autoComplete="email" />
            </Field>
            <p>
              <input id="isAdult" name="isAdult" type="checkbox" required />
              <label htmlFor="isAdult"> {labels.isAdult}</label>
            </p>
            <p>
              <input id="marketingConsent" name="marketingConsent" type="checkbox" />
              <label htmlFor="marketingConsent"> {labels.marketingConsent}</label>
            </p>
            <Trap />
            <button type="submit">{text.notify.submit}</button>
          </form>
        </>
      )}
    </>
  )
}
