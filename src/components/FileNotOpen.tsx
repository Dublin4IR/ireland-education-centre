import type { BeforeListTableServerProps } from 'payload'
import { isId } from '../consultations/endpoints'

// Above the list of student documents: for staff whose link did not open (`answerBrowsers`, src/collections/StudentDocuments.ts),
// and after a file was deleted on its own page (DeleteFile.tsx).
export const FileNotOpen = ({ searchParams }: BeforeListTableServerProps) => {
  if (searchParams?.file === 'not-open') return <p role="status">That file cannot be opened. It is gone, or its virus check has not passed: the list shows the state of each file.</p>
  if (searchParams?.file !== 'deleted') return null
  return (
    <p role="status">
      The file was deleted. The student is not told by the site.{' '}
      {isId(searchParams.student) && <a href={`/admin/collections/messages?student=${searchParams.student}`}>Write to the student why</a>}
    </p>
  )
}
