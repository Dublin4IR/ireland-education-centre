import { ValidationError, type DateField, type Field, type FieldHook, type SanitizedConfig } from 'payload'
import { DATE_EXAMPLE, DATE_FORMAT, HOW_DATE } from './dateFormat'
import { readable } from './words'

// The date box sends { typed: '...' } for a text it cannot read.
export const isDate = (value: unknown) => (typeof value === 'string' || value instanceof Date) && !Number.isNaN(new Date(value).getTime())

// "Edit many" forgets a box of ours as soon as another one is chosen, and shows Payload's own in its place, which takes a fee as
// cents and drops a date it cannot read. Payload draws a box with an `afterInput` anew each time, so an empty one keeps ours.
export const KEEP_BOX = { afterInput: [] }

// A draft skips the field checks, and the database then fails on a text that is no date. Any other save meets Payload's own
// date check, together with the checks of the other boxes.
// A date in another shape is refused in every save: "07/06/2027" was stored as 6 July and the number 5 as 1 January 1970.
const DAY = /^(19|2[01])\d\d-\d\d-\d\d([T ]|$)/
const refuseNoDate: FieldHook = ({ collection, data, field, global, path, req, value }) => {
  const empty = value === null || value === undefined || value === ''
  const good = isDate(value) && (value instanceof Date || DAY.test(value))
  const left = typeof value !== 'number' && !isDate(value) && data?._status !== 'draft' // to Payload's own check
  if (empty || good || left) return value
  throw new ValidationError({ collection: collection?.slug, global: global?.slug, errors: [{ label: (field as DateField).label as string, message: HOW_DATE, path: path.join('.') }], req }, req.t)
}

const fieldsIn = <T extends Field['type']>(type: T, fields: Field[]): Extract<Field, { type: T }>[] =>
  fields.flatMap((field) => {
    if (field.type === type) return [field as Extract<Field, { type: T }>]
    const inner = field.type === 'tabs' ? field.tabs : field.type === 'blocks' ? field.blocks : 'fields' in field ? [field] : []
    return inner.flatMap((one) => fieldsIn(type, one.fields))
  })

// Every date box of the staff screens and their list filters, in one place, Payload's own fields included. On the finished
// config, so a new field needs nothing.
export const dateBoxes = (config: SanitizedConfig) => {
  for (const field of [...config.collections, ...config.globals].flatMap((c) => fieldsIn('date', c.fields))) {
    const { admin = {}, hooks = {} } = field
    field.admin = {
      ...admin,
      components: { ...KEEP_BOX, ...admin.components, Field: '/components/DateBox#DateBox' },
      date: { ...admin.date, ...DATE_FORMAT } as typeof admin.date,
      placeholder: DATE_EXAMPLE,
    }
    field.hooks = { ...hooks, beforeValidate: [...(hooks.beforeValidate ?? []), refuseNoDate] }
  }
}

// Every choice list of the staff screens: "On list" for `on_list`. What is stored and sent stays as it is.
export const plainChoices = (config: SanitizedConfig) => {
  for (const field of [...config.collections, ...config.globals].flatMap((c) => fieldsIn('select', c.fields))) {
    field.options = field.options.map((option) => (typeof option === 'string' ? { label: readable(option), value: option } : option))
  }
}
