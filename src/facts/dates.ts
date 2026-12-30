import { ValidationError, type DateField, type Field, type FieldHook, type SanitizedConfig } from 'payload'
import { DATE_EXAMPLE, DATE_FORMAT, HOW_DATE } from './dateFormat'

// The date box sends { typed: '...' } for a text it cannot read.
export const isDate = (value: unknown) => (typeof value === 'string' || value instanceof Date) && !Number.isNaN(new Date(value).getTime())

// "Edit many" forgets a box of ours as soon as another one is chosen, and shows Payload's own in its place, which takes a fee as
// cents and drops a date it cannot read. Payload draws a box with an `afterInput` anew each time, so an empty one keeps ours.
export const KEEP_BOX = { afterInput: [] }

// A draft skips the field checks, and the database then fails on a text that is no date. Any other save meets Payload's own
// date check, together with the checks of the other boxes.
const refuseNoDate: FieldHook = ({ collection, data, field, global, path, req, value }) => {
  if (data?._status !== 'draft' || !value || isDate(value)) return value
  throw new ValidationError({ collection: collection?.slug, global: global?.slug, errors: [{ label: (field as DateField).label as string, message: HOW_DATE, path: path.join('.') }], req }, req.t)
}

const datesIn = (fields: Field[]): DateField[] =>
  fields.flatMap((field) => {
    if (field.type === 'date') return [field]
    const inner = field.type === 'tabs' ? field.tabs : field.type === 'blocks' ? field.blocks : 'fields' in field ? [field] : []
    return inner.flatMap((one) => datesIn(one.fields))
  })

// Every date box of the staff screens and their list filters, in one place, Payload's own fields included. On the finished
// config, so a new field needs nothing.
export const dateBoxes = (config: SanitizedConfig) => {
  for (const field of [...config.collections, ...config.globals].flatMap((c) => datesIn(c.fields))) {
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
