import config from '@payload-config'
import { getPayload } from 'payload'
import { Problems } from '../../../../../leads/ui'
import { QuoteForm } from '../../../../../leads/forms'
import { text } from '../../../../../leads/text'

export const metadata = { title: text.quote.title }
export const dynamic = 'force-dynamic' // reads the topic list, which staff edit

export default async function QuotePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams
  const payload = await getPayload({ config })
  const { trainingTopics } = await payload.findGlobal({ slug: 'site-settings', select: { trainingTopics: true }, overrideAccess: false })
  const topics = (trainingTopics ?? []).map((t) => t.label)
  return (
    <>
      <h1>{text.quote.title}</h1>
      {query.done === '1' ? (
        <p role="status">{text.quote.done}</p>
      ) : (
        <QuoteForm topics={topics} problems={<Problems query={query} />}>
          <p>{text.quote.intro}</p>
        </QuoteForm>
      )}
    </>
  )
}
