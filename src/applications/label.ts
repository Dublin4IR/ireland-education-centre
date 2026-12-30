import type { CollectionAfterReadHook, CollectionBeforeOperationHook, Field, Where } from 'payload'
import { hasRole } from '../access'
import type { Application } from '../payload-types'

// "Demo Student, BSc Computing, Sample College, September 2027": one application among several of one student, on every staff
// screen. Nothing is stored, so a changed name is right at once. As `labelOf` in src/facts/college.ts: to Payload the field
// is another name for `studentName`, so sorting works by that one, and all it needs is in the row itself.
// In full: Payload's choice box looks for the typed words in the name once more, so "September" would never find "Sep".
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const PARTS = { studentName: true, courseTitle: true, partnerName: true, intakeMonth: true, intakeYear: true, closedAt: true }

export const applicationLabel: Field = {
  name: 'label',
  type: 'text',
  label: 'Application',
  virtual: 'studentName',
  access: { read: ({ req }) => hasRole(req.user, 'admin', 'adviser'), create: () => false, update: () => false },
  // A column in the list, no box on the form. No filter: Payload would make it one of `studentName`, which has its own.
  admin: { condition: () => false, disableListFilter: true },
}

// What is typed into a choice box, word by word, in any part of the name.
const WORDS = 12 // each costs a look at every row
const find = (typed: string): Where => ({
  and: typed.split(/[\s,]+/).filter(Boolean).slice(0, WORDS).map((word) => {
    // The cheap ones first: Postgres stops at the first that fits, and looking inside three texts is the slow part.
    const or: Where[] = [
      ...(/^20\d\d$/.test(word) ? [{ intakeYear: { equals: Number(word) } }] : []),
      ...MONTHS.flatMap((month, i) => (word.length > 2 && month.toLowerCase().startsWith(word.toLowerCase()) ? [{ intakeMonth: { equals: i + 1 } }] : [])),
      ...(word.toLowerCase() === 'closed' ? [{ closedAt: { exists: true } }] : []),
      ...['studentName', 'courseTitle', 'partnerName'].map((field) => ({ [field]: { like: word } })),
    ]
    return { or }
  }),
})
const inWhere = (where: Where): Where =>
  Object.fromEntries(
    Object.entries(where).flatMap(([key, value]): [string, unknown][] => {
      if (/^(and|or)$/i.test(key)) return [[key, Array.isArray(value) ? value.map(inWhere) : value]]
      const { like, ...rest } = (value ?? {}) as { like?: unknown }
      if (key !== 'label' || typeof like !== 'string') return [[key, value]]
      return [['and', [find(like), ...(Object.keys(rest).length ? [{ label: rest }] : [])]]]
    }),
  ) as Where

// Only for those who may read the field. For a student it stays another word for their own name, on their own rows.
export const askLabel: CollectionBeforeOperationHook = ({ args, operation, req }) => {
  if (operation !== 'read' || !hasRole(req.user, 'admin', 'adviser')) return
  const { select, where } = args as { select?: Record<string, unknown>; where?: Where }
  return { ...args, ...(select?.label ? { select: { ...select, ...PARTS } } : {}), ...(where ? { where: inWhere(where) } : {}) }
}
export const addLabel: CollectionAfterReadHook<Application> = ({ doc }) =>
  doc.label && doc.courseTitle && doc.partnerName && doc.intakeMonth && doc.intakeYear
    ? { ...doc, label: `${doc.label}, ${doc.courseTitle}, ${doc.partnerName}, ${MONTHS[doc.intakeMonth - 1]} ${doc.intakeYear}${doc.closedAt ? ', closed' : ''}` }
    : doc
