import type { BeforeListTableServerProps, JSONFieldServerProps, TextFieldServerProps } from 'payload'
import { hasRole } from '../access'
import { QUESTIONS, type Answers } from '../applications/answers'
import { StatusSelect } from './StatusSelect'

// Staff screens for applications. React prints what the student typed as text, never as HTML.

export const StatusField = async ({ data, path, payload, req }: TextFieldServerProps) => {
  const { applicationStatuses } = await payload.findGlobal({ slug: 'site-settings', depth: 0 })
  const now = data?.status
  // Only what the server could accept (src/collections/Applications.ts checks again, and counts the open ones).
  const open = !data?.closedAt || (hasRole(req.user, 'admin') && !data?.papersDeletedAt)
  const options = (applicationStatuses ?? []).filter((s) => s.key === now || (s.key !== 'started' && (open || s.isClosing)))
  return <StatusSelect path={path} options={options.map(({ key, label, isClosing }) => ({ label, value: key, closing: Boolean(isClosing) }))} readOnly={!data?.submittedAt || !data?.student} />
}

export const AnswersField = ({ data }: JSONFieldServerProps) => {
  const given = (data?.answers ?? {}) as Answers
  // In the order of the form: the database does not keep one.
  const answers = (Object.keys(QUESTIONS) as (keyof Answers)[]).filter((key) => given[key] !== undefined).map((key) => [key, given[key]] as const)
  return (
    <section className="field-type">
      <h3>Answers</h3>
      {answers.length ? (
        <dl>
          {answers.map(([key, value]) => (
            <div key={key}>
              <dt>
                <strong>{QUESTIONS[key].label}</strong>
              </dt>
              <dd style={{ margin: '0 0 1em', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{key === 'englishTest' && value === 'not_yet' ? 'not yet' : String(value)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>None.</p>
      )}
    </section>
  )
}

export const StatusFilter = async ({ payload }: BeforeListTableServerProps) => {
  const { applicationStatuses } = await payload.findGlobal({ slug: 'site-settings', depth: 0 })
  const list = `${payload.config.routes.admin}/collections/applications`
  return (
    <nav aria-label="Filter by status">
      <a href={list}>All</a>
      {(applicationStatuses ?? []).map(({ key, label }) => (
        <span key={key}>
          {' | '}
          <a href={`${list}?where[or][0][and][0][status][equals]=${key}`}>{label}</a>
        </span>
      ))}
    </nav>
  )
}
