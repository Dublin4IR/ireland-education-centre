import { testName, type Answers } from '../../../../../applications/answers'
import { documentsOn } from '../../../../../documents/storage'
import { DeleteFileForm, UploadForm } from '../../_lib/forms'
import { one, type Query } from '../../_lib/next'
import { Done, intake } from '../../_lib/parts'
import { ScanWatch } from '../../_lib/ScanWatch'
import { student } from '../../_lib/session'
import { text } from '../../_lib/text'
import { Time } from '../../_lib/Time'

export const metadata = { title: text.documents.title }
const t = text.documents
const HOUR = 60 * 60 * 1000

// The student's own files (PRD L1-26). Read with the student's own rights. The link to a file goes through the one route
// that checks, logs and hands out a five-minute link (src/collections/StudentDocuments.ts).
export default async function DocumentsPage({ searchParams }: { searchParams: Query }) {
  const { payload, user } = await student('/account/documents')
  const [{ docs: files }, { docs: applications }] = await Promise.all([
    payload.find({
      collection: 'student-documents', overrideAccess: false, user, pagination: false, depth: 0, sort: '-createdAt',
      select: { originalName: true, docType: true, scanStatus: true, application: true, filename: true, createdAt: true },
    }),
    payload.find({
      collection: 'applications', overrideAccess: false, user, pagination: false, depth: 0, sort: '-createdAt',
      select: { courseTitle: true, partnerName: true, intakeMonth: true, intakeYear: true, submittedAt: true, closedAt: true, answers: true },
    }),
  ])
  const byId = new Map(applications.map((a) => [a.id, a]))
  const open = applications.filter((a) => !a.closedAt)
  const titleOf = (a: (typeof applications)[number]) => `${a.courseTitle}, ${a.partnerName}, ${intake(a)}`
  const nameOf = (f: (typeof files)[number]) => f.originalName ?? f.filename ?? ''
  // How long until each waiting file has waited an hour.
  const now = new Date().getTime()
  const left = new Map(files.filter((f) => f.scanStatus === 'pending').map((f) => [f.id, new Date(f.createdAt).getTime() + HOUR - now]))
  const soon = [...left.values()].filter((ms) => ms > 0)
  return (
    <>
      <h1>{t.title}</h1>
      <Done what={one((await searchParams).done)} when={{ 'file-not-open': true }} />
      <p>{t.intro}</p>
      <p>{t.rules}</p>
      <h2>{t.list}</h2>
      <ScanWatch files={files.map((f) => ({ id: f.id, name: nameOf(f), state: f.scanStatus }))} lateIn={soon.length ? Math.min(...soon) : undefined} />
      {files.length === 0 ? (
        <p>{t.none}</p>
      ) : (
        <ul>
          {files.map((f) => {
            const application = byId.get(String(f.application))
            // Deleting is for files of an application not sent yet, and for files that failed the check.
            const failed = f.scanStatus === 'infected' || f.scanStatus === 'rejected'
            const name = nameOf(f)
            const isTest = f.docType === 'english_test'
            const typed = (application?.answers as Answers | null | undefined)?.englishTestName
            const test = isTest && typed ? testName(typed) : ''
            return (
              <li key={f.id}>
                <p>
                  <strong style={{ overflowWrap: 'anywhere' }}>{name}</strong>
                  <br />
                  {t.type}: <span>{test ? t.englishTest(test) : t.types[f.docType]}</span>
                  {test.startsWith('TOEFL iBT®') ? <small> {t.ets}</small> : null}
                  {isTest && !test && application ? <span> <a href={application.submittedAt ? '/account/messages' : `/account/applications/${application.id}`}>{application.submittedAt ? t.whichTestSent : t.whichTest}</a></span> : null}
                  <br />
                  {t.application}: {application ? titleOf(application) : text.none}
                  <br />
                  {t.uploaded}: <Time at={f.createdAt} />
                  <br />
                  {t.state}: <span>{f.scanStatus === 'clean' ? <a href={`/api/student-documents/file/${encodeURIComponent(f.filename ?? '')}`} aria-label={`${t.open}: ${name}`}>{t.open}</a> : (left.get(f.id) ?? 1) <= 0 ? t.late : t[f.scanStatus]}</span>
                </p>
                {documentsOn && (failed || !application?.submittedAt) ? <DeleteFileForm id={f.id} name={name} /> : null}
              </li>
            )
          })}
        </ul>
      )}
      <h2>{t.add}</h2>
      {!documentsOn ? (
        <p>{t.off}</p>
      ) : open.length === 0 ? (
        <p>
          {t.noOpen} <a href="/account/applications">{text.applications.title}</a>
        </p>
      ) : (
        // The intake first: a choice box of the browser cuts the end of a long name.
        <UploadForm applications={open.map((a) => ({ id: a.id, title: `${intake(a)}: ${a.courseTitle}, ${a.partnerName}` }))} canProve={open.some((a) => a.submittedAt)} />
      )}
    </>
  )
}
