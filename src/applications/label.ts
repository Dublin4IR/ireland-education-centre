import { sql } from '@payloadcms/db-postgres'
import type { CollectionAfterReadHook, CollectionBeforeOperationHook, Field, PayloadRequest, Where } from 'payload'
import { hasRole } from '../access'
import { currentTx } from '../db/tables'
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

// "Müller" and "Muller" are one name to whoever types it. Only Latin letters lose their accents: the vowel signs of Bengali
// are marks too, and part of the word.
const APART: Record<string, string> = { ß: 'ss', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', æ: 'ae', œ: 'oe', ı: 'i' }
export const plain = (text: string) =>
  text.normalize('NFD').replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1').normalize('NFC').toLowerCase().replace(/[ßøłđðþæœı]/g, (letter) => APART[letter])

const LATIN = /\p{Script=Latin}/u
const ACCENTED = '[\\u00C0-\\u024F\\u0300-\\u036F\\u1E00-\\u1EFF]'
const db = async (req: PayloadRequest) => (await currentTx(req)) ?? req.payload.db.drizzle

// The students' names with such a letter, for the names that the database's own search misses.
// ponytail: reads them all once for each search, 15,000 applications in five years; a stored plain name if that gets slow.
type Names = { name: string; plain: string }[]
const accented = async (req: PayloadRequest): Promise<Names> => {
  const { rows } = await (await db(req)).execute<{ name: string }>(sql`SELECT DISTINCT student_name AS name FROM applications WHERE student_name ~ ${ACCENTED}`)
  return rows.map(({ name }) => ({ name, plain: plain(name) }))
}
const wordsOf = (typed: string) => typed.split(/[\s,]+/).filter(Boolean).slice(0, WORDS)
// Each of the words, in any part of the name.
const nameLike = (words: string[], names: Names): Where[] => {
  const typed = words.join(' ')
  const asked: Where[] = [{ studentName: { like: typed } }]
  if (!LATIN.test(typed)) return asked
  const bare = words.map(plain)
  if (bare.join(' ') !== typed.toLowerCase()) asked.push({ studentName: { like: bare.join(' ') } })
  const found = names.filter((n) => bare.every((word) => n.plain.includes(word))).map((n) => n.name)
  return found.length ? [...asked, { studentName: { in: found } }] : asked
}

// What is typed into a choice box, word by word, in any part of the name.
const WORDS = 12 // each costs a look at every row
const find = (typed: string, names: Names): Where => ({
  and: wordsOf(typed).map((word) => {
    // The cheap ones first: Postgres stops at the first that fits, and looking inside three texts is the slow part.
    const or: Where[] = [
      ...(/^20\d\d$/.test(word) ? [{ intakeYear: { equals: Number(word) } }] : []),
      ...MONTHS.flatMap((month, i) => (word.length > 2 && month.toLowerCase().startsWith(word.toLowerCase()) ? [{ intakeMonth: { equals: i + 1 } }] : [])),
      ...(word.toLowerCase() === 'closed' ? [{ closedAt: { exists: true } }] : []),
      ...nameLike([word], names),
      ...['courseTitle', 'partnerName'].map((field) => ({ [field]: { like: word } })),
    ]
    return { or }
  }),
})
const inWhere = (where: Where, names: Names): Where =>
  Object.fromEntries(
    Object.entries(where).flatMap(([key, value]): [string, unknown][] => {
      if (/^(and|or)$/i.test(key)) return [[key, Array.isArray(value) ? value.map((one) => inWhere(one, names)) : value]]
      const { like, ...rest } = (value ?? {}) as { like?: unknown }
      if ((key !== 'label' && key !== 'studentName') || typeof like !== 'string') return [[key, value]]
      const asked = key === 'label' ? find(like, names) : { or: nameLike(wordsOf(like), names) }
      return [['and', [asked, ...(Object.keys(rest).length ? [{ [key]: rest }] : [])]]]
    }),
  ) as Where

// The first text that a search by name is for.
const typedIn = (where: Where, fields: string[]): string | undefined => {
  for (const [key, value] of Object.entries(where)) {
    const { like } = (value ?? {}) as { like?: unknown }
    const typed = Array.isArray(value) ? value.map((one) => typedIn(one, fields)).find(Boolean) : fields.includes(key) && typeof like === 'string' ? like : undefined
    if (typed) return typed
  }
}
const askNames = async (where: Where, req: PayloadRequest) => (typedIn(where, ['label', 'studentName']) ? inWhere(where, await accented(req)) : where)

// The list of files, searched by the student's name as well (src/collections/StudentDocuments.ts). The applications are found first:
// joining every file with its application for each search took half as long again.
const applicationsOf = async (typed: string, req: PayloadRequest) => {
  const words = wordsOf(typed)
  const bare = LATIN.test(typed) ? words.map(plain) : []
  const every = (all: string[]) => sql.join(all.map((word) => sql`student_name ILIKE ${`%${word}%`}`), sql` AND `)
  if (!words.length) return []
  const { rows } = await (await db(req)).execute<{ id: string; name: string; hit: boolean }>(sql`
    SELECT id, student_name AS name, hit FROM (SELECT id, student_name, (${every(words)}) ${bare.length && bare.join(' ') !== words.join(' ').toLowerCase() ? sql`OR (${every(bare)})` : sql``} AS hit FROM applications) a
    WHERE hit ${bare.length ? sql`OR student_name ~ ${ACCENTED}` : sql``}`)
  return rows.filter(({ hit, name }) => hit || bare.every((word) => plain(name).includes(word))).map(({ id }) => id)
}
const byName = async (where: Where, req: PayloadRequest): Promise<Where> => {
  const all: Where[] = []
  for (const [key, value] of Object.entries(where)) {
    const { like, ...rest } = (value ?? {}) as { like?: unknown }
    if (Array.isArray(value)) {
      const parts: Where[] = []
      for (const one of value) parts.push(await byName(one, req))
      all.push({ [key]: parts })
    } else if (key !== 'studentName' || typeof like !== 'string') all.push({ [key]: value } as Where)
    else all.push({ application: { in: await applicationsOf(like, req) } }, ...(Object.keys(rest).length ? [{ [key]: rest } as Where] : []))
  }
  return all.length === 1 ? all[0] : { and: all }
}
export const askStudentName: CollectionBeforeOperationHook = async ({ args, operation, req }) => {
  const { where } = args as { where?: Where }
  return operation === 'read' && where && hasRole(req.user, 'admin', 'adviser') ? ({ ...args, where: await byName(where, req) } as typeof args) : args
}

// Only for those who may read the field. For a student it stays another word for their own name, on their own rows.
export const askLabel: CollectionBeforeOperationHook = async ({ args, context, operation, req }) => {
  if (operation !== 'read' || !hasRole(req.user, 'admin', 'adviser')) return args
  const { select, where } = args as { select?: Record<string, unknown>; where?: Where }
  context.typedLabel = where && typedIn(where, ['label'])
  return { ...args, ...(select?.label ? { select: { ...select, ...PARTS } } : {}), ...(where ? { where: await askNames(where, req) } : {}) } as typeof args
}
// Payload's choice box throws away what does not hold the typed words letter by letter, so a name that was found without its
// accents says what it was found by: 'Müller, BSc Computing, Sample College, September 2027 (found by "Muller")'.
const foundBy = (label: string, typed: unknown) =>
  typeof typed !== 'string' || typed.split(' ').every((word) => label.toLowerCase().includes(word.toLowerCase())) ? label : `${label} (found by "${typed}")`
export const addLabel: CollectionAfterReadHook<Application> = ({ context, doc }) =>
  doc.label && doc.courseTitle && doc.partnerName && doc.intakeMonth && doc.intakeYear
    ? { ...doc, label: foundBy(`${doc.label}, ${doc.courseTitle}, ${doc.partnerName}, ${MONTHS[doc.intakeMonth - 1]} ${doc.intakeYear}${doc.closedAt ? ', closed' : ''}`, context.typedLabel) }
    : doc
