import { documentsOn } from '../../../../../documents/storage'
import { DeleteFileForm, UploadForm } from '../../_lib/forms'
import { student } from '../../_lib/session'
import { text } from '../../_lib/text'
import { Time } from '../../_lib/Time'

export const metadata = { title: text.documents.title }
const t = text.documents

// The student's own files (PRD L1-26). Read with the student's own rights. The link to a file goes through the one route
// that checks, logs and hands out a five-minute link (src/collections/StudentDocuments.ts).
export default async function DocumentsPage() {
  const { payload, user } = await student('/account/documents')
  const [{ docs: files }, { docs: applications }] = await Promise.all([
    payload.find({
      collection: 'student-documents', overrideAccess: false, user, pagination: false, depth: 0, sort: '-createdAt',
      select: { originalName: true, docType: true, scanStatus: true, application: true, filename: true, createdAt: true },
    }),
    payload.find({
      collection: 'applications', overrideAccess: false, user, pagination: false, depth: 0, sort: '-createdAt',
      select: { courseTitle: true, partnerName: true, submittedAt: true, closedAt: true },
    }),
  ])
  const byId = new Map(applications.map((a) => [a.id, a]))
  const open = applications.filter((a) => !a.closedAt)
  return (
    <>
      <h1>{t.title}</h1>
      <p>{t.intro}</p>
      <p>{t.rules}</p>
      <h2>{t.list}</h2>
      {files.length === 0 ? (
        <p>{t.none}</p>
      ) : (
        <ul>
          {files.map((f) => {
            const application = byId.get(String(f.application))
            // Deleting is for files of an application not sent yet, and for files that failed the check.
            const failed = f.scanStatus === 'infected' || f.scanStatus === 'rejected'
            const name = f.originalName ?? f.filename ?? ''
            return (
              <li key={f.id}>
                <p>
                  <strong style={{ overflowWrap: 'anywhere' }}>{name}</strong>
                  <br />
                  {t.type}: {t.types[f.docType]}
                  <br />
                  {t.application}: {application ? `${application.courseTitle}, ${application.partnerName}` : text.none}
                  <br />
                  {t.uploaded}: <Time at={f.createdAt} />
                  <br />
                  {t.state}: {f.scanStatus === 'clean' ? <a href={`/api/student-documents/file/${encodeURIComponent(f.filename ?? '')}`} aria-label={`${t.open}: ${name}`}>{t.open}</a> : t[f.scanStatus]}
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
        <UploadForm applications={open.map((a) => ({ id: a.id, title: `${a.courseTitle}, ${a.partnerName}` }))} canProve={open.some((a) => a.submittedAt)} />
      )}
    </>
  )
}
