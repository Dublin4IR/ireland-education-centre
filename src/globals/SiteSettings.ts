import { APIError, Forbidden, type GlobalAfterChangeHook, type GlobalBeforeOperationHook, type GlobalConfig, type PayloadRequest } from 'payload'
import { sql } from '@payloadcms/db-postgres'
import { adminOnly, adminOnlyField, verifiedStaffField } from '../access'
import { FIXED_STATUSES } from '../db/applications'
import { requireTx } from '../db/tables'
import { wholeDoc } from './wholeDoc'

type Status = { key: string; is_closing: boolean }
const repeated = (values: unknown[]) => new Set(values).size !== values.length

// Both lists are the stored rows: when a version is restored, `doc` is the version's row and has no list at all.
const stored = async (req: PayloadRequest) => (await (await requireTx(req)).execute<Status>(sql`SELECT key, is_closing FROM site_settings_application_statuses`)).rows
const before = new WeakMap<PayloadRequest, Status[]>() // for the hook after the write
// The locks make a second Admin who saves at the same moment wait, and then compare with what the first one stored. The table one
// works before the first save too, when there is no row; the row one makes a change of status wait (Applications.ts).
// Payload asks the access rule only after this hook, so it is asked here first: a refused request must not wait for the lock or hold it.
const noteStatuses: GlobalBeforeOperationHook = async ({ args, global, operation, overrideAccess, req }) => {
  if (operation === 'update' || operation === 'restoreVersion') {
    if (!overrideAccess && !(await global.access.update({ req }))) throw new Forbidden(req.t)
    const tx = await requireTx(req)
    await tx.execute(sql`LOCK TABLE site_settings IN SHARE ROW EXCLUSIVE MODE`)
    await tx.execute(sql`SELECT 1 FROM site_settings FOR UPDATE`)
    before.set(req, await stored(req))
  }
  return args
}

// Applications store the status key, so a key stays as it is once made (doc 07 4.6). A removed key could come back
// under a new name, so removing is refused too. Compares keys, not row ids: the browser sends those.
// After the write, because restoring an old version runs no earlier hook; an error here undoes the whole save.
const keepStatusKeys: GlobalAfterChangeHook = async ({ doc, req }) => {
  const [old, now] = [before.get(req), await stored(req)]
  if (!old) throw new Error('the old statuses are not known')
  const lost = old.filter((s) => !now.some((n) => n.key === s.key))
  if (lost.length) {
    throw new APIError(`A status key cannot be changed or removed: ${lost.map((s) => s.key).join(', ')}. Change its label instead.`, 400)
  }
  // Applications with a status are stored as open or closed, so that cannot turn round while one has it, and never for the
  // eight the code knows. Nobody can take the status meanwhile: a change of status waits for this save (Applications.ts).
  const turned = now.filter((s) => old.some((o) => o.key === s.key && o.is_closing !== s.is_closing))
  if (!turned.length) return doc
  const tx = await requireTx(req)
  const { rows } = await tx.execute<{ status: string }>(sql`SELECT DISTINCT status FROM applications WHERE status IN (${sql.join(turned.map((s) => sql`${s.key}`), sql`, `)})`)
  const fixed = turned.map((s) => s.key).filter((key) => FIXED_STATUSES.includes(key) || rows.some((r) => r.status === key))
  if (fixed.length) throw new APIError(`Whether a status closes the application cannot change for the built-in ones, or while an application has it: ${fixed.join(', ')}.`, 400)
  return doc
}

// Payload lets null through to a write that fails with 500. A list left out of the save is fine, and
// so is 0: the admin form gives that for an empty list while someone is typing.
const list =
  <Row>(check: (rows: Row[]) => true | string) =>
  (rows: unknown) =>
    rows === undefined || rows === 0 ? check([]) : Array.isArray(rows) ? check(rows as Row[]) : 'Send a list.'

// Company details, pillars and application statuses (T1-02, T1-03, T1-26). The real values are typed in the admin
// panel, never in this repo.
export const SiteSettings: GlobalConfig = {
  slug: 'site-settings',
  versions: { max: 0 }, // every version stays, as for the facts: the company details are on the site
  custom: { totp: { disableAccessWrapper: { read: true } } }, // the public site shows these (G13)
  access: {
    read: () => true, // everything but the status list, see its own rule below
    update: adminOnly,
    readVersions: adminOnly,
  },
  hooks: { beforeOperation: [wholeDoc, noteStatuses], afterChange: [keepStatusKeys] },
  fields: [
    // Irish law asks for these four on a company's website (Companies Act 2014, s.151(2): read on revisedacts.lawreform.ie, 30 Nov 2026).
    { name: 'companyName', type: 'text', admin: { description: 'The full registered name of the company, as on its registration papers, not the trading name. It stands at the foot of every page.' } },
    { name: 'legalForm', type: 'text', admin: { description: 'What kind of company it is, in the words of its registration papers, for example: private company limited by shares. It stands after the name.' } },
    { name: 'companyNumber', type: 'text', admin: { description: 'The company number from the Companies Registration Office. Not the number of the business name: that is another one.' } },
    { name: 'registeredOffice', type: 'textarea', admin: { description: 'The registered office of the company with its Eircode, as the Companies Registration Office has it, also when the team works somewhere else.' } },
    {
      name: 'pillars',
      type: 'array',
      maxRows: 5,
      admin: { description: 'The order here is the order in the menu.' },
      validate: list<{ pillar?: string }>((rows) => !repeated(rows.map((r) => r.pillar)) || 'Each pillar can be listed once.'),
      fields: [
        { name: 'pillar', type: 'select', required: true, options: ['1', '2', '3', '4', '5'] },
        { name: 'brandName', type: 'text', required: true },
      ],
    },
    {
      // The topics on the corporate quote form (D-200, doc 07 4.6). "Other" is always offered by the form itself.
      // Empty to start with: the real list is typed in the admin panel after the owner has checked it.
      name: 'trainingTopics',
      type: 'array',
      maxRows: 50,
      admin: { description: 'Topics shown on the corporate quote form. The form adds "Other" by itself.' },
      validate: list<{ label?: unknown }>((rows) => {
        const labels = rows.map((r) => String(r.label ?? '').trim().toLowerCase())
        if (repeated(labels)) return 'Each topic can be listed once.'
        return !labels.includes('other') || 'Leave out "Other": the form adds it.'
      }),
      fields: [
        {
          name: 'label',
          type: 'text',
          required: true,
          maxLength: 100,
          // Spaces at the ends and runs of spaces are tidied, so the label on the page is the label that is stored.
          hooks: { beforeValidate: [({ value }) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value)] },
        },
      ],
    },
    {
      name: 'applicationStatuses',
      type: 'array',
      // Signed-in staff only, with 2-step passed. Students get the labels from GET /api/applications/statuses.
      access: { read: verifiedStaffField, update: adminOnlyField },
      validate: list<Status>((rows) => !repeated(rows.map((r) => r.key)) || 'Each status key must be different.'),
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
