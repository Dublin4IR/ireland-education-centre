import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'
import { takesApplications } from '../../../../../../collections/Applications'
import { getCourse, moved } from '../../../../../../site/data'
import { isSlug } from '../../../../../../site/rules'
import { CourseView } from '../../../../../../site/views'

type Props = { params: Promise<{ partner: string; course: string }> }
const load = async ({ params }: Props) => {
  const { partner, course } = await params
  return isSlug(partner) && isSlug(course) ? getCourse(partner, course) : null
}
export async function generateMetadata(props: Props): Promise<Metadata> {
  return { title: (await load(props))?.title }
}

export default async function Page(props: Props) {
  const course = await load(props)
  if (!course) {
    const { partner, course: slug } = await props.params
    const now = isSlug(partner) && isSlug(slug) ? await moved(partner, slug) : null
    if (now) permanentRedirect(now)
    notFound()
  }
  return <CourseView course={course} apply={course.offerings.some((o) => takesApplications(o))} />
}
