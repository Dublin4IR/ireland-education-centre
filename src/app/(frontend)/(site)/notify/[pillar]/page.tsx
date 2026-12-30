import config from '@payload-config'
import { notFound } from 'next/navigation'
import { getPayload } from 'payload'
import { PILLARS } from '../../../../../leads/rules'
import { NotifyForm } from '../../../../../leads/forms'
import { text } from '../../../../../leads/text'
import { Problems } from '../../../../../leads/ui'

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
  return (
    <>
      <h1>{text.notify.title(list)}</h1>
      {query.done === '1' ? (
        <p role="status">{text.notify.done}</p>
      ) : (
        <NotifyForm pillar={pillar} problems={<Problems query={query} />}>
          <p>{text.notify.intro}</p>
        </NotifyForm>
      )}
    </>
  )
}
