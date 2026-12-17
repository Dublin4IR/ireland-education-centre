import { statusLabels } from '../../../../../collections/Applications'
import { one, type Query } from '../../_lib/next'
import { Done, Facts, intake } from '../../_lib/parts'
import { student } from '../../_lib/session'
import { text } from '../../_lib/text'

export const metadata = { title: text.applications.title }
const t = text.applications

export default async function ApplicationsPage({ searchParams }: { searchParams: Query }) {
  const { payload, user } = await student('/account/applications')
  const [{ docs }, statuses] = await Promise.all([
    payload.find({
      collection: 'applications', sort: '-createdAt', select: { courseTitle: true, partnerName: true, intakeMonth: true, intakeYear: true, status: true },
      joins: false, depth: 0, pagination: false, overrideAccess: false, user,
    }),
    statusLabels(payload),
  ])
  return (
    <>
      <h1>{t.title}</h1>
      <Done what={one((await searchParams).done)} when={{ 'draft-deleted': true }} />
      <p>{t.intro}</p>
      {docs.length ? (
        <ul>
          {docs.map((a) => (
            <li key={a.id}>
              <a href={`/account/applications/${a.id}`}>
                {a.courseTitle}, {a.partnerName}
              </a>
              <Facts
                of={[
                  [t.intake, intake(a)],
                  [t.status, statuses.find((s) => s.key === a.status)?.label ?? a.status],
                ]}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p>{t.none}</p>
      )}
      <p>
        <a href="/account/saved">{text.start.saved}</a>
      </p>
    </>
  )
}
