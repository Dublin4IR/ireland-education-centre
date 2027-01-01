import { sql } from '@payloadcms/db-postgres'
import { APIError, type CollectionBeforeOperationHook, type DateFieldValidation, type Field, type FieldHook, type NumberFieldSingleValidation, type TextFieldSingleValidation } from 'payload'
import { adminOnlyField, hasRole } from '../access'
import { requireTx } from '../db/tables'
import { KEEP_BOX } from './dates'

// Payload skips every check here while saving a draft and runs them all on publish.

export const httpsUrl: TextFieldSingleValidation = (value, { required }) => {
  if (!value) return required ? 'This field is required.' : true
  return (/^https:\/\/[^\s\\]+$/.test(value) && URL.canParse(value)) || 'Must be a full address starting with https://'
}

export const slugText: TextFieldSingleValidation = (value) =>
  /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value ?? '') || 'Use lowercase letters, numbers and single hyphens only.'

// Money is whole cents (doc 07 G2).
export const wholeCents: NumberFieldSingleValidation = (value, { required }) => {
  if (value === null || value === undefined) return required ? 'This field is required.' : true
  return (Number.isSafeInteger(value) && value >= 0) || 'Enter whole cents, for example 1250000 for 12,500 euro.'
}

export const wholeNumber =
  (min: number, max: number): NumberFieldSingleValidation =>
  (value) =>
    (Number.isInteger(value) && value! >= min && value! <= max) || `Enter a whole number from ${min} to ${max}.`

// Compared as Dublin calendar days: the date picker stores noon, so "today" must pass in the morning too.
const dublinDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(d)
export const notInFuture: DateFieldValidation = (value) => {
  const day = value ? new Date(value) : undefined
  if (!day || Number.isNaN(day.getTime())) return 'Enter the date this was checked.'
  return dublinDay(day) <= dublinDay(new Date()) || 'The checked date cannot be in the future.'
}

// checkedOn plus N months, kept inside the target month (31 Aug plus 6 is the last day of February).
export const reviewDueFrom = (checkedOn: unknown, months: unknown): string | null => {
  if (!checkedOn || typeof months !== 'number') return null
  const due = new Date(checkedOn as string | Date)
  const day = due.getUTCDate()
  due.setUTCDate(1)
  due.setUTCMonth(due.getUTCMonth() + months + 1, 0) // last day of the target month
  due.setUTCDate(Math.min(day, due.getUTCDate()))
  return Number.isNaN(due.getTime()) ? null : due.toISOString() // drafts may hold nonsense
}

export const https = (name: string, required = false): Field => ({ name, type: 'text', required, validate: httpsUrl })

const SLUG_FORM = 'Lowercase letters, numbers and hyphens.'
// For a college or a course: the site sends visitors on from an address that was published before.
export const SLUG_FORWARDS = `${SLUG_FORM} If you change it on a published page, the old address leads to the new one. Better not take an address that another one had before: its old links would lead here.`
export const slug = (unique = true, help = `${SLUG_FORM} Changing it on a published page breaks old links and search results.`): Field => ({ name: 'slug', type: 'text', required: true, unique, validate: slugText, admin: { description: help } })

// Typed and shown in euro on the staff screens; the database, the API and the loader hold cents.
const EURO_LABELS: Record<string, string> = { feeNonEuCents: 'Fee for non-EU students (euro)', feeEuCents: 'Fee for EU students (euro)', amountCents: 'Amount (euro)' }
export const cents = (name: string, required = false): Field => ({
  name,
  label: EURO_LABELS[name],
  type: 'number',
  required,
  min: 0,
  validate: wholeCents,
  admin: {
    components: { ...KEEP_BOX, Field: '/components/EuroBox#EuroBox', Cell: '/components/EuroBox#EuroCell', Diff: '/components/EuroBox#EuroDiff' },
    disableListFilter: true, // Payload's filter box would ask for cents under a label that says euro
  },
})

// Whether this save writes a version only, and never the row itself. Payload tells no later hook.
export const noteDraft: CollectionBeforeOperationHook = ({ args, req }) => void (req.context.draftOnly = Boolean((args as { draft?: boolean }).draft))

// The field rule below only drops what the request sent. Payload then fills the field from the newest version, which may be
// a restored old one or older than an archive saved a moment ago, so for anyone but an Admin what is stored decides, read
// under the lock of the row. NO KEY: the lock the save's own UPDATE takes, so saving a course does not wait for its partner.
// A date that an Admin left in a draft (or took out there) waits in the newest version. Another person's draft carries it on, and
// what would write the row is refused: it can neither put that date on the site nor drop it.
const keepArchived: FieldHook = async ({ collection, context, data, operation, originalDoc, req, value }) => {
  if (operation !== 'update' || !req.user || hasRole(req.user, 'admin')) return value
  const tx = await requireTx(req)
  const table = collection!.slug
  const { rows: [live] } = await tx.execute<{ at: string | null }>(sql`SELECT archived_at AS at FROM ${sql.identifier(table)} WHERE id = ${originalDoc.id} FOR NO KEY UPDATE`)
  const { rows: [newest = live] } = await tx.execute<{ at: string | null }>(
    sql`SELECT version_archived_at AS at FROM ${sql.identifier(`_${table}_v`)} WHERE parent_id = ${originalDoc.id} AND latest ORDER BY updated_at DESC LIMIT 1`,
  )
  const [now, waits] = [live, newest].map((row) => (row?.at ? new Date(row.at).toISOString() : null))
  if (now === waits) return now
  // `leaves`: "Unpublish" (refuseDelete.ts). Published together with `?draft=true` is no draft to Payload.
  if (context.leaves || (context.draftOnly && (context.isRestoringVersion || data?._status === 'draft'))) return waits
  throw new APIError('An Admin changed the archive date in a draft here and only an Admin can publish that. Save your change as a draft or ask an Admin to publish it.', 409, undefined, true)
}

// Archiving takes a row off the public site and keeps it for old applications (D-145). Admin only.
export const archivedAt: Field = {
  name: 'archivedAt',
  type: 'date',
  index: true,
  access: { create: adminOnlyField, update: adminOnlyField },
  hooks: { beforeChange: [keepArchived] },
  admin: { description: 'Set and publish to take this off the public site. Clear it to bring it back.' },
}

// The shared fact columns (doc 07 section 3). No source or no checked date means no publishing (T1-07).
export const factFields = (reviewEveryMonths = 6, source?: string): Field[] => [
  { ...https('sourceUrl', true), admin: { position: 'sidebar', description: source } } as Field,
  { name: 'checkedOn', type: 'date', required: true, validate: notInFuture, admin: { position: 'sidebar', description: "The day you compared this with the page in Source Url. Today or earlier." } },
  {
    name: 'reviewEveryMonths',
    type: 'number',
    required: true,
    defaultValue: reviewEveryMonths,
    validate: wholeNumber(1, 60),
    admin: { position: 'sidebar' },
  },
  {
    name: 'reviewDue',
    type: 'date',
    index: true,
    access: { create: () => false, update: () => false },
    admin: { position: 'sidebar', readOnly: true },
    hooks: { beforeChange: [({ siblingData }) => reviewDueFrom(siblingData.checkedOn, siblingData.reviewEveryMonths)] },
  },
]
