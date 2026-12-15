import type { DateFieldValidation, Field, NumberFieldSingleValidation, TextFieldSingleValidation } from 'payload'
import { adminOnlyField } from '../access'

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

export const slug = (unique = true): Field => ({ name: 'slug', type: 'text', required: true, unique, validate: slugText })

export const cents = (name: string, required = false): Field => ({ name, type: 'number', required, min: 0, validate: wholeCents })

// ponytail: plain JSON because no rich text editor package is installed. Same jsonb column, so adding
// the editor later changes the field type here and needs no migration.
export const richBody = (name: string): Field => ({ name, type: 'json', required: true })

// Archiving takes a row off the public site and keeps it for old applications (D-145). Admin only.
export const archivedAt: Field = {
  name: 'archivedAt',
  type: 'date',
  index: true,
  access: { create: adminOnlyField, update: adminOnlyField },
  admin: { description: 'Set and publish to take this off the public site. Clear it to bring it back.' },
}

// The shared fact columns (doc 07 section 3). No source or no checked date means no publishing (T1-07).
export const factFields = (reviewEveryMonths = 6): Field[] => [
  { ...https('sourceUrl', true), admin: { position: 'sidebar' } } as Field,
  { name: 'checkedOn', type: 'date', required: true, validate: notInFuture, admin: { position: 'sidebar' } },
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
