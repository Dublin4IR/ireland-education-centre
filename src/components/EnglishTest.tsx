import { sql } from '@payloadcms/db-postgres'
import type { DefaultServerCellComponentProps, FieldDescriptionServerProps, Payload } from 'payload'
import { testName } from '../applications/answers'
import { isAdviser, isId } from '../consultations/endpoints'

// Which English test a student's file is about, for staff. The name stands in the application only, so it is read there.
const kind = async (payload: Payload, file: unknown) => {
  if (!isId(file)) return null
  const { rows } = await payload.db.drizzle.execute<{ name: string | null }>(sql`
    SELECT a.answers->>'englishTestName' AS name FROM student_documents d LEFT JOIN applications a ON a.id = d.application_id
    WHERE d.id = ${file} AND d.doc_type = 'english_test'`)
  return rows[0] ? `English test result (${rows[0].name ? testName(rows[0].name) : 'not named in the application'})` : null
}

// In the list of files. The rows are the ones this person may read.
// ponytail: one read by id for each English test on the page, 100 rows at most; read them together if the list gets slow.
export const KindCell = async ({ cellData, field, link, payload, rowData }: DefaultServerCellComponentProps) => {
  const option = 'options' in field ? field.options?.find((o) => typeof o === 'object' && o.value === cellData) : undefined
  const words = (cellData === 'english_test' && (await kind(payload, rowData.id))) || (typeof option === 'object' ? String(option.label) : String(cellData ?? ''))
  return link ? <a href={`/admin/collections/student-documents/${rowData.id}`}>{words}</a> : words
}

// Under the kind, on the page of the file.
export const KindNote = async ({ id, req }: FieldDescriptionServerProps & { id?: unknown }) => {
  const words = (await isAdviser(req)) ? await kind(req.payload, id) : null
  return words ? <div className="field-description">{words}</div> : null
}
