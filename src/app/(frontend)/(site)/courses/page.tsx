import type { Metadata } from 'next'
import { permanentRedirect } from 'next/navigation'
import { getPartner, getPartners, listCourses, moved } from '../../../../site/data'
import { parseCourseFilter, type Params } from '../../../../site/rules'
import { text } from '../../../../site/text'
import { CoursesView, query } from '../../../../site/views'

export const metadata: Metadata = { title: text.courses.title }
export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const parsed = parseCourseFilter(await searchParams)
  const owner = parsed.partner ? await getPartner(parsed.partner) : null
  const now = parsed.partner && !owner ? await moved(parsed.partner) : null // a renamed university
  if (now) permanentRedirect(`/courses${query({ ...parsed, partner: now.split('/').at(-1) }, parsed.page)}`)
  const campuses = owner?.campuses ?? []
  // A campus belongs to one university: when the university changes, or the campus is not public, the box shows "Any",
  // so the list must be unfiltered by campus too.
  const { bad, ...filter } = { ...parsed, campus: campuses.some((c) => c.id === parsed.campus) ? parsed.campus : undefined }
  const [partners, listing] = await Promise.all([getPartners(), bad ? { courses: [], pages: 0, page: 1 } : listCourses(filter)])
  return <CoursesView filter={{ ...filter, bad }} listing={listing} partners={partners} campuses={campuses} />
}
