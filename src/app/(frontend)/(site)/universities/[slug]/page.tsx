import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'
import { getPartner, listCourses, moved } from '../../../../../site/data'
import { isSlug, parseCourseFilter, type Params } from '../../../../../site/rules'
import { PartnerView } from '../../../../../site/views'

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Params> }
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params
  return { title: (isSlug(slug) && (await getPartner(slug))?.partner.name) || undefined }
}

export default async function Page({ params, searchParams }: Props) {
  const { slug } = await params
  const found = isSlug(slug) ? await getPartner(slug) : null
  if (!found) {
    const now = isSlug(slug) ? await moved(slug) : null
    if (now) permanentRedirect(now)
    notFound()
  }
  // The address decides the university; a ?partner= in it is ignored.
  const parsed = parseCourseFilter({ ...(await searchParams), partner: slug })
  const { bad, ...filter } = { ...parsed, campus: found.campuses.some((c) => c.id === parsed.campus) ? parsed.campus : undefined }
  const listing = bad ? { courses: [], pages: 0, page: 1 } : await listCourses(filter)
  return <PartnerView {...found} filter={{ ...filter, bad }} listing={listing} />
}
