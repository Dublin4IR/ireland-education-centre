import type { Payload } from 'payload'
import { isId } from '../../../../../consultations/endpoints'
import type { Course } from '../../../../../payload-types'
import { RemoveForm, SaveForm, type Item } from '../../_lib/forms'
import { one, type Query } from '../../_lib/next'
import { Done } from '../../_lib/parts'
import { student } from '../../_lib/session'
import { text } from '../../_lib/text'

export const metadata = { title: text.saved.title }
const t = text.saved

// The title of what "Save" on a public page brought here, read by the public's rules. Null when the public cannot see it.
const titleOf = async (payload: Payload, kind: Item['kind'], id: string) => {
  if (!isId(id)) return null
  const { docs } = await payload.find({ collection: `${kind}s`, where: { id: { equals: id } }, select: { title: true }, depth: 0, limit: 1, overrideAccess: false })
  return docs[0]?.title ?? null
}

// With ?course=<id> or ?scholarship=<id> it asks whether to save that one. Opening the address saves nothing: a link
// on another site must not write in someone's account.
export default async function SavedPage({ searchParams }: { searchParams: Query }) {
  const query = await searchParams
  const kind = one(query.course) ? 'course' : 'scholarship'
  const id = one(query[kind])
  const { payload, user } = await student(id ? `/account/saved?${kind}=${encodeURIComponent(id)}` : '/account/saved')
  const { docs } = await payload.find({ collection: 'saved-items', sort: '-createdAt', depth: 2, pagination: false, overrideAccess: false, user })
  // What has left the site comes back as its bare id: the student may not read it any more.
  // `page`: where the public sees it. A scholarship has its place in their list.
  const items = docs.flatMap((d): (Item & { page: string | null })[] => {
    const [kind, value] = d.course ? (['course', d.course] as const) : (['scholarship', d.scholarship] as const)
    if (!value) return []
    if (typeof value === 'string') return [{ kind, id: value, title: t.gone, page: null }]
    const { id, title } = value
    if (kind === 'scholarship') return [{ kind, id, title, page: `/scholarships#${id}` }]
    const { partner, slug } = value as Course
    return [{ kind, id, title, page: typeof partner === 'object' ? `/courses/${partner.slug}/${slug}` : null }]
  })
  const title = id ? await titleOf(payload, kind, id) : null
  const isSaved = items.some((i) => i.kind === kind && i.id === id)
  return (
    <>
      <h1>{t.title}</h1>
      <Done what={one(query.done)} when={{ 'item-saved': items.length > 0, removed: true }} />
      {!id ? null : !title ? (
        <p>{t.cannotSave}</p>
      ) : isSaved ? (
        <p>{t.already(title)}</p>
      ) : (
        <>
          <p>{t.askToSave(title)}</p>
          <SaveForm kind={kind} id={id} title={title} />
        </>
      )}
      {items.length ? null : (
        <p>
          {t.none} <a href="/courses">{text.start.courses}</a>
        </p>
      )}
      {(['course', 'scholarship'] as const).map((what) => {
        const list = items.filter((i) => i.kind === what)
        return list.length ? (
          <section key={what}>
            <h2>{what === 'course' ? t.courses : t.scholarships}</h2>
            <ul>
              {list.map(({ page, ...item }) => (
                <li key={item.id}>
                  <p>
                    {page ? <a href={page}>{item.title}</a> : item.title} {what === 'course' && page ? <a href={`/account/applications/new?course=${item.id}`} aria-label={`${t.apply}: ${item.title}`}>{t.apply}</a> : null}
                  </p>
                  <RemoveForm {...item} />
                </li>
              ))}
            </ul>
          </section>
        ) : null
      })}
    </>
  )
}
