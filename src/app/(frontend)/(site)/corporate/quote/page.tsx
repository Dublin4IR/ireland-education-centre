import config from '@payload-config'
import { getPayload } from 'payload'
import { Field, Problems, Trap } from '../../../../../leads/ui'
import { text } from '../../../../../leads/text'
import { OTHER } from '../../../../../leads/rules'

export const metadata = { title: text.quote.title }
export const dynamic = 'force-dynamic' // reads the topic list, which staff edit

export default async function QuotePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams
  const payload = await getPayload({ config })
  const { trainingTopics } = await payload.findGlobal({ slug: 'site-settings', select: { trainingTopics: true }, overrideAccess: false })
  const topics = (trainingTopics ?? []).map((t) => t.label)
  const { labels } = text.quote
  return (
    <>
      <h1>{text.quote.title}</h1>
      {query.done === '1' ? (
        <p role="status">{text.quote.done}</p>
      ) : (
        <>
          <p>{text.quote.intro}</p>
          <Problems query={query} />
          <form method="post" action="/api/quote-requests/submit">
            <Field name="companyName" label={labels.companyName}>
              <input id="companyName" name="companyName" required maxLength={200} autoComplete="organization" />
            </Field>
            <Field name="contactName" label={labels.contactName}>
              <input id="contactName" name="contactName" required maxLength={100} autoComplete="name" />
            </Field>
            <Field name="email" label={labels.email}>
              <input id="email" name="email" type="email" required maxLength={254} autoComplete="email" />
            </Field>
            <Field name="teamSize" label={labels.teamSize}>
              <input id="teamSize" name="teamSize" type="number" required min={1} max={100000} step={1} inputMode="numeric" />
            </Field>
            <Field name="topic" label={labels.topic}>
              <select id="topic" name="topic" required defaultValue="">
                <option value="" disabled>
                  {text.quote.choose}
                </option>
                {topics.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
                <option value={OTHER}>{OTHER}</option>
              </select>
            </Field>
            {/* Needed only when the topic is "Other". The server checks it; the page cannot hide it without JavaScript,
                so the browser asks for it only when "Other" is the one choice there is. */}
            <Field name="topicOther" label={`${labels.topicOther} (${OTHER})`}>
              <input id="topicOther" name="topicOther" maxLength={200} required={topics.length === 0} />
            </Field>
            <Field name="message" label={labels.message}>
              <textarea id="message" name="message" rows={5} maxLength={2000} />
            </Field>
            <Trap />
            <button type="submit">{text.quote.submit}</button>
          </form>
        </>
      )}
    </>
  )
}
