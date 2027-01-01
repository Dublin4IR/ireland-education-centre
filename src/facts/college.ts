import { sql } from '@payloadcms/db-postgres'
import {
  createDataloaderCacheKey,
  ValidationError,
  type CollectionAfterReadHook,
  type CollectionBeforeChangeHook,
  type CollectionBeforeOperationHook,
  type Field,
  type FilterOptions,
  type PayloadRequest,
  type RelationshipFieldSingleValidation,
} from 'payload'
import { relationship } from 'payload/shared'
import { isStaff } from '../access'
import { contentStaffField } from './access'
import { requireTx } from '../db/tables'
import { MONTHS } from './dateFormat'
import { OTHER_COLLEGE } from './words'

// Which college (partner) a course, a campus and an intake belong to. These run in `beforeChange`, before Payload's own field
// checks and, unlike those, for drafts too. A college that is no id is left to Payload and the database.
type Table = 'courses' | 'campuses' | 'offerings'
const isId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)

// The words stand in the message itself, so the notice on screen and the loader's report show them, not only the red box. The box has
// room for the first sentence.
// No comma or colon in them: the notice would cut them into a list there.
const refuse = (message: string, ...paths: string[]) => {
  const [first] = message.match(/^[^.]+\./)!
  const error = new ValidationError({ errors: paths.map((path) => ({ path, message: first })) })
  error.message = message
  return error
}

// The values a row has now: on the site, and in its newest version. (The main row of something never published is only its first draft.)
const now = (table: Table, value: string, where: string, is: unknown) => sql`
  SELECT ${sql.identifier(value)} AS value FROM ${sql.identifier(table)} WHERE ${sql.identifier(where)} = ${is} AND _status = 'published'
  UNION SELECT ${sql.identifier(`version_${value}`)} FROM ${sql.identifier(`_${table}_v`)}
    WHERE ${sql.identifier(where === 'id' ? 'parent_id' : `version_${where}`)} = ${is} AND latest`

// An intake: campus and course of one college, and not there already.
export const checkIntake: CollectionBeforeChangeHook = async ({ context, data, originalDoc, req }) => {
  if (context.leaves) return // `takeOff`
  const { course, campus } = data
  if (course && !isId(course)) throw refuse('Choose a course from the list.', 'course')
  if (campus && !isId(campus)) throw refuse('Choose a campus from the list.', 'campus')
  if (!isId(course) || !isId(campus)) return
  const tx = await requireTx(req)
  // Held until the save ends, so neither can move to another college meanwhile. The campus first, as the loader writes them.
  await tx.execute(sql`SELECT 1 FROM campuses WHERE id = ${campus} FOR SHARE`)
  await tx.execute(sql`SELECT 1 FROM courses WHERE id = ${course} FOR SHARE`)
  const whole = (value: unknown) => (Number.isSafeInteger(value) ? value : null)
  // Two people who make the same intake at one moment: the second waits here, and is then told in words instead of by the database.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${[course, campus, data.intakeYear, data.intakeMonth].join().toLowerCase()}, 0))`)
  const { rows: [found] } = await tx.execute<{ mixed: boolean; twice: boolean }>(sql`SELECT
    (SELECT count(DISTINCT value) > 1 FROM (${now('courses', 'partner_id', 'id', course)} UNION ${now('campuses', 'partner_id', 'id', campus)}) c) AS mixed,
    EXISTS (SELECT 1 FROM offerings WHERE course_id = ${course} AND campus_id = ${campus} AND intake_year = ${whole(data.intakeYear)}
      AND intake_month = ${whole(data.intakeMonth)} AND id IS DISTINCT FROM ${originalDoc?.id ?? null}::uuid) AS twice`)
  if (found.mixed) throw refuse(`${OTHER_COLLEGE} A change of college that waits in a draft counts too.`, 'campus')
  if (found.twice) throw refuse('This intake exists already. Open that one or change the course or campus or month or year here.', 'course', 'campus', 'intakeMonth', 'intakeYear')
}

// A course or campus with intakes stays with its college, or `checkIntake` would have been for nothing.
const keepCollege =
  (table: 'courses' | 'campuses', what: string): CollectionBeforeChangeHook =>
  async ({ context, data, operation, originalDoc, req }) => {
    const { partner } = data
    if (operation !== 'update' || !isId(partner) || context.leaves) return
    const [own, other, otherTable] = table === 'courses' ? (['course_id', 'campus_id', 'campuses'] as const) : (['campus_id', 'course_id', 'courses'] as const)
    const { id } = originalDoc
    const tx = await requireTx(req)
    const colleges = async () => (await tx.execute<{ value: string | null }>(now(table, 'partner_id', 'id', id))).rows.flatMap(({ value }) => value ?? [])
    const moves = (all: string[]) => all.some((value) => value !== partner.toLowerCase())
    const before = await colleges()
    if (before.length && !moves(before)) return
    // Waits for an intake that is being saved for this row (see above), then looks again.
    await tx.execute(sql`SELECT 1 FROM ${sql.identifier(table)} WHERE id = ${id} FOR NO KEY UPDATE`)
    const { rows } = await tx.execute(sql`SELECT 1 FROM (${now('offerings', other, own, id)}) intake
      WHERE ${moves(await colleges())} OR EXISTS (SELECT 1 FROM (${now(otherTable, 'partner_id', 'id', sql`intake.value`)}) c WHERE c.value <> ${partner}) LIMIT 1`)
    if (rows.length) throw refuse(`This ${what} has intakes so it cannot move to another college. Make a new ${what} instead.`, 'partner')
  }
export const keepCourseCollege = keepCollege('courses', 'course')
export const keepCampusCollege = keepCollege('campuses', 'campus')

// The database's own rule (`indexes` of the collection), said in words first. Two at the same moment still meet the database.
export const onceAtCollege =
  (table: 'courses' | 'campuses', field: 'slug' | 'name'): CollectionBeforeChangeHook =>
  async ({ context, data, originalDoc, req }) => {
    if (!isId(data.partner) || typeof data[field] !== 'string' || context.leaves) return
    const { rows } = await (await requireTx(req)).execute(
      sql`SELECT 1 FROM ${sql.identifier(table)} WHERE partner_id = ${data.partner} AND ${sql.identifier(field)} = ${data[field]} AND id IS DISTINCT FROM ${originalDoc?.id ?? null}::uuid`,
    )
    if (rows.length) throw refuse(`A ${table === 'courses' ? 'course' : 'campus'} with this ${field} exists already at this college.`, field)
  }

// The campus box offers the campuses of the course's college.
export const campusesOfCourse: FilterOptions = async ({ data, req }) => {
  if (!isId(data?.course)) return true
  const course = await req.payload.findByID({ collection: 'courses', id: data.course, depth: 0, draft: true, select: { partner: true }, disableErrors: true, overrideAccess: false, user: req.user, req })
  return isId(course?.partner) ? { partner: { equals: course.partner } } : true
}
// Payload would judge the save by that filter too, from the main row alone and with words of its own. `checkIntake` does it.
export const campusId: RelationshipFieldSingleValidation = (value, options) => relationship(value, { ...options, filterOptions: undefined } as never) as true

// "Main campus, Sample College Dublin": what the choice lists show for a course or a campus. Nothing is stored, so a renamed college
// is right at once. To Payload the field is another name for the row's own (`virtual`), so searching and sorting work by that one.
// The college is added only when the field is asked for by name, which the choice lists and (with `enableListViewSelectAPI`) the
// list pages do; other reads cost nothing more.
export const labelOf = (field: 'name' | 'title' | 'course.title', label: string): Field => ({
  name: 'label',
  type: 'text',
  label,
  virtual: field,
  access: { read: contentStaffField, create: () => false, update: () => false },
  admin: { condition: () => false }, // a column in the list, no box on the form
})
const askWith =
  (...fields: string[]): CollectionBeforeOperationHook =>
  ({ args, context, operation }) => {
    const { select } = args as { select?: Record<string, unknown> }
    if (operation !== 'read' || !select?.label) return
    context.labelWithCollege = true
    return { ...args, select: { ...select, ...Object.fromEntries(fields.map((name) => [name, true])) } }
  }
export const askCollege = askWith('partner')
// Payload looks up the course of every row for the label before it asks who may read it. Visitors may not and our own code has no use
// for it, so there it does not look.
export const askIntake: CollectionBeforeOperationHook = (given) => {
  const { operation, req } = given
  const args = given.args as { select?: object }
  if (operation === 'read' && !args.select && !isStaff(req.user)) return { ...args, select: { label: false } } as never
  return askWith('course', 'intakeMonth', 'intakeYear')(given)
}

const idOf = (link: unknown) => (link && typeof link === 'object' ? (link as { id: string }).id : (link as string))
// One query for all rows of the page. `overrideAccess`: the label is left only for those who may read every college and course.
const load = (req: PayloadRequest, collectionSlug: 'partners' | 'courses', link: unknown, field: 'name' | 'partner') => {
  const key = createDataloaderCacheKey({ collectionSlug, currentDepth: 0, depth: 0, docID: idOf(link), draft: true, fallbackLocale: null as never, locale: null as never, overrideAccess: true, select: { [field]: true }, showHiddenFields: false, transactionID: req.transactionID as string })
  return req.payloadDataLoader.load(key) as Promise<{ name?: string; partner?: string } | null>
}
export const addCollege: CollectionAfterReadHook = async ({ context, doc, req }) => {
  if (!context.labelWithCollege || !doc.label || !doc.partner) return doc
  const college = await load(req, 'partners', doc.partner, 'name')
  return college?.name ? { ...doc, label: `${doc.label}, ${college.name}` } : doc
}

// "MSc Data, Sample College Dublin, September 2027". An intake has no name of its own, so its label is the title of its course.
export const nameIntake: CollectionAfterReadHook = async ({ context, doc, overrideAccess, req }) => {
  const asked = context.labelWithCollege
  if (!asked && !doc.label) return doc
  const { label, ...rest } = doc
  // Payload fills in what comes from another row only after it has asked the rule of the field.
  if (!overrideAccess && !(await contentStaffField({ req } as never))) return rest
  const course = asked && doc.course ? await load(req, 'courses', doc.course, 'partner') : null
  const college = course?.partner ? await load(req, 'partners', course.partner, 'name') : null
  const start = doc.intakeMonth && doc.intakeYear ? `${MONTHS[doc.intakeMonth - 1]} ${doc.intakeYear}` : null
  return { ...rest, label: [label || 'No course yet', college?.name, start].filter(Boolean).join(', ') }
}
