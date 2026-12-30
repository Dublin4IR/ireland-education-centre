import { notFound } from 'next/navigation'
import type { Answers } from '../../../../../../applications/answers'
import { statusLabels } from '../../../../../../collections/Applications'
import { isId } from '../../../../../../consultations/endpoints'
import { AnswersForm, DeleteDraftForm } from '../../../_lib/forms'
import { one, type Query } from '../../../_lib/next'
import { Done, Facts, intake, Typed } from '../../../_lib/parts'
import { student } from '../../../_lib/session'
import { text } from '../../../_lib/text'
import { Time } from '../../../_lib/Time'

export const metadata = { title: text.applications.one }
const t = text.applications

const shown = (key: keyof Answers, value: unknown): string =>
  value === undefined || value === null || value === ''
    ? text.none
    : key === 'englishTest'
      ? (text.english[value as keyof typeof text.english] ?? text.none)
      : key === 'payment'
        ? (text.payment[value as keyof typeof text.payment] ?? text.none)
        : String(value)

export default async function ApplicationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Query }) {
  const { id } = await params
  const { payload, user } = await student(isId(id) ? `/account/applications/${id}` : '/account/applications')
  if (!isId(id)) notFound()
  // Someone else's is not found, like one that does not exist. Only what is named here is read: no note, no staff.
  const { docs } = await payload.find({
    collection: 'applications', where: { id: { equals: id } }, pagination: false, depth: 1, overrideAccess: false, user,
    select: { courseTitle: true, partnerName: true, campusName: true, intakeMonth: true, intakeYear: true, status: true, answers: true, submittedAt: true, closedAt: true, history: true },
  })
  const [application] = docs
  if (!application) notFound()
  const statuses = await statusLabels(payload)
  const label = (key: string) => statuses.find((s) => s.key === key)?.label ?? key
  // ponytail: the newest 50 steps, as the collection gives them; a real application has about ten.
  // The same status twice, after the first step: a correction of the birth date, which is no step.
  const steps = (application.history?.docs ?? []).flatMap((e) => (typeof e === 'object' && (e.fromStatus !== e.toStatus || e.toStatus === 'started') ? [{ id: e.id, status: e.toStatus, at: e.createdAt }] : [])).reverse()
  const answers = (application.answers ?? {}) as Answers
  const isDraft = !application.submittedAt && !application.closedAt
  return (
    <>
      <h1>{application.courseTitle}</h1>
      <Done what={one((await searchParams).done)} when={{ started: isDraft, sent: !!application.submittedAt }} />
      <Facts
        of={[
          [t.university, application.partnerName],
          [t.campus, application.campusName],
          [t.intake, intake(application)],
          [t.status, label(application.status)],
        ]}
      />
      <p>
        <a href="/account/documents">{text.documents.title}</a>
      </p>
      <h2>{t.steps}</h2>
      <ol>
        {steps.map((s) => (
          <li key={s.id}>
            {label(s.status)}: <Time at={s.at} />
          </li>
        ))}
      </ol>
      <h2>{t.answers}</h2>
      {isDraft ? (
        <>
          <p>{t.draftNote}</p>
          <AnswersForm id={application.id} answers={answers} />
          <DeleteDraftForm id={application.id} />
        </>
      ) : (
        <>
          <p>
            {application.closedAt ? t.closedNote : t.sentNote} <a href="/account/messages">{t.write}</a>
          </p>
          <Facts of={(Object.keys(text.questions) as (keyof Answers)[]).map((key) => [text.questions[key], <Typed key={key}>{shown(key, answers[key])}</Typed>])} />
        </>
      )}
    </>
  )
}
