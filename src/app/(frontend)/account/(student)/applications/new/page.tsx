import { takesApplications } from '../../../../../../collections/Applications'
import { isId } from '../../../../../../consultations/endpoints'
import type { Campus } from '../../../../../../payload-types'
import { StartForm } from '../../../_lib/forms'
import { one, type Query } from '../../../_lib/next'
import { intake } from '../../../_lib/parts'
import { student } from '../../../_lib/session'
import { text } from '../../../_lib/text'

export const metadata = { title: text.start.title }
const t = text.start
const irishDay = new Intl.DateTimeFormat('en-IE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Dublin' })

export default async function NewApplicationPage({ searchParams }: { searchParams: Query }) {
  const id = one((await searchParams).course)
  const { payload } = await student(id ? `/account/applications/new?course=${encodeURIComponent(id)}` : '/account/applications/new')
  // By the public's rules, as the endpoint does: a hidden course, campus or intake is not here.
  const { docs: [course] = [] } = isId(id) ? await payload.find({ collection: 'courses', where: { id: { equals: id } }, select: { title: true, partner: true }, depth: 1, limit: 1, overrideAccess: false }) : {}
  const partner = course?.partner
  const { docs } = course
    ? await payload.find({ collection: 'offerings', where: { course: { equals: course.id } }, sort: ['intakeYear', 'intakeMonth'], depth: 1, pagination: false, overrideAccess: false })
    : { docs: [] }
  const intakes = docs
    .filter((o) => takesApplications(o) && typeof o.campus === 'object')
    .map((o) => ({
      id: o.id,
      label: [(o.campus as Campus).name, intake(o), o.applicationDeadline && t.deadline(irishDay.format(new Date(o.applicationDeadline)))].filter(Boolean).join(', '),
    }))
  return (
    <>
      <h1>{t.title}</h1>
      {course ? (
        <p>
          {course.title}
          {typeof partner === 'object' && partner ? `, ${partner.name}` : ''}
        </p>
      ) : null}
      {intakes.length ? <StartForm intakes={intakes} /> : <p>{!id ? t.noCourse : course ? t.noIntakes : t.notOffered}</p>}
      <p>
        <a href="/courses">{t.courses}</a>
      </p>
      <p>
        <a href="/account/saved">{t.saved}</a>
      </p>
    </>
  )
}
