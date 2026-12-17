import { APIError, type GlobalAfterChangeHook, type GlobalConfig } from 'payload'
import { adminOnly, adminOnlyField, verifiedStaffField } from '../access'

type Status = { key?: string | null; isClosing?: boolean | null }
const repeated = (values: unknown[]) => new Set(values).size !== values.length

// Applications store the status key, so a key stays as it is once made (doc 07 4.6). A removed key could come back
// under a new name, so removing is refused too. Compares keys, not row ids: the browser sends those.
// After the write, because restoring an old version runs no earlier hook; an error here undoes the whole save.
// ponytail: two Admins saving in the same second can still drop a new key; lock the row if that ever happens.
const keepStatusKeys: GlobalAfterChangeHook = ({ doc, previousDoc }) => {
  const keys = new Set(((doc.applicationStatuses ?? []) as Status[]).map((s) => s.key))
  const lost = ((previousDoc?.applicationStatuses ?? []) as Status[]).filter((s) => !keys.has(s.key))
  if (lost.length) {
    throw new APIError(`A status key cannot be changed or removed: ${lost.map((s) => s.key).join(', ')}. Change its label instead.`, 400)
  }
  // Applications with this status are stored as open or closed, so that cannot turn round later.
  const turned = ((doc.applicationStatuses ?? []) as Status[]).filter((s) =>
    ((previousDoc?.applicationStatuses ?? []) as Status[]).some((p) => p.key === s.key && Boolean(p.isClosing) !== Boolean(s.isClosing)),
  )
  if (turned.length) throw new APIError(`Whether a status closes the application cannot change: ${turned.map((s) => s.key).join(', ')}.`, 400)
  return doc
}

// Company details, pillars and application statuses (T1-02, T1-03, T1-26). The real values are typed in the admin
// panel, never in this repo.
export const SiteSettings: GlobalConfig = {
  slug: 'site-settings',
  versions: true,
  custom: { totp: { disableAccessWrapper: { read: true } } }, // the public site shows these (G13)
  access: {
    read: () => true, // everything but the status list, see its own rule below
    update: adminOnly,
    readVersions: adminOnly,
  },
  hooks: { afterChange: [keepStatusKeys] },
  fields: [
    { name: 'companyName', type: 'text' },
    { name: 'legalForm', type: 'text' },
    { name: 'companyNumber', type: 'text' },
    { name: 'registeredOffice', type: 'textarea' },
    {
      name: 'pillars',
      type: 'array',
      maxRows: 5,
      admin: { description: 'The order here is the order in the menu.' },
      validate: (rows) => !repeated(((rows ?? []) as { pillar?: string }[]).map((r) => r.pillar)) || 'Each pillar can be listed once.',
      fields: [
        { name: 'pillar', type: 'select', required: true, options: ['1', '2', '3', '4', '5'] },
        { name: 'brandName', type: 'text', required: true },
      ],
    },
    {
      name: 'applicationStatuses',
      type: 'array',
      // Signed-in staff only, with 2-step passed. Students get the labels from GET /api/applications/statuses.
      access: { read: verifiedStaffField, update: adminOnlyField },
      validate: (rows) => !repeated(((rows ?? []) as Status[]).map((r) => r.key)) || 'Each status key must be different.',
      fields: [
        {
          name: 'key',
          type: 'text',
          required: true,
          admin: { description: 'Small letters, digits and _. Cannot be changed or removed after saving.' },
          validate: (value: unknown) =>
            (typeof value === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(value)) || 'Use small letters, digits and _, starting with a letter.',
        },
        { name: 'label', type: 'text', required: true },
        { name: 'isClosing', type: 'checkbox', defaultValue: false, required: true },
        {
          name: 'defaultOutcome',
          type: 'select',
          enumName: 'enum_status_default_outcome', // the automatic name is over Postgres's 63 characters
          options: ['offer', 'refused', 'withdrawn', 'enrolled', 'other'],
        },
      ],
    },
  ],
}
