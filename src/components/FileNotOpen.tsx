import type { BeforeListTableServerProps } from 'payload'

// Above the list of student documents, for staff whose link did not open (`answerBrowsers`, src/collections/StudentDocuments.ts).
export const FileNotOpen = ({ searchParams }: BeforeListTableServerProps) =>
  searchParams?.file === 'not-open' ? <p role="status">That file cannot be opened. It is gone, or its virus check has not passed: the list shows the state of each file.</p> : null
