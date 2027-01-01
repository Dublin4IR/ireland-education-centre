import { sql } from '@payloadcms/db-postgres'
import { APIError, Forbidden, ValidationError, type GlobalAfterChangeHook, type GlobalBeforeOperationHook, type GlobalConfig, type NumberField, type PayloadRequest } from 'payload'
import { adminOnly } from '../access'
import { requireTx } from '../db/tables'
import { countDue, RULES, type Kind, type Periods } from '../jobs/due'
import { wholeDoc } from './wholeDoc'

// Each period has its own minimum against a typing slip, 7 where 72 was meant (doc 07 4.6, guard 1).
// `kinds`: what a shorter one makes the next run delete (guard 2).
const ROWS = 'Rows to delete'
type Period = { name: keyof Periods; label: string; defaultValue: number; min: number; description: string; kinds: Kind[] }
const PERIODS: Period[] = [
  { name: 'tier1Months', label: 'Papers of a closed case (months)', defaultValue: 12, min: 6, description: 'Months after a case closes until its papers are deleted.', kinds: ['papers'] },
  { name: 'tier2Months', label: 'Record of a closed case (months)', defaultValue: 72, min: 24, description: 'Months after a case closes until the thin record and enrolment proof are deleted.', kinds: ['cases'] },
  { name: 'leadsMonths', label: 'Leads nobody acted on (months)', defaultValue: 12, min: 3, description: 'Months until a lead nobody acted on is deleted.', kinds: ['quoteRequests', 'signups'] },
  { name: 'unconfirmedAccountDays', label: 'Accounts with no confirmed email (days)', defaultValue: 30, min: 7, description: 'Days until an account with no confirmed email is deleted.', kinds: ['unconfirmed'] },
  { name: 'signinLogMonths', label: 'Sign-in log (months)', defaultValue: 12, min: 3, description: 'Months the sign-in log is kept, and after a student file is deleted, the log of what staff did with it.', kinds: ['signinLog', 'fileLog'] },
  { name: 'dormantAccountMonths', label: 'Unused accounts (months)', defaultValue: 24, min: 12, description: 'Months without sign-in until an account is deleted.', kinds: ['unusedAccounts'] },
  { name: 'dormantWarningDays', label: 'Warning before an unused account goes (days)', defaultValue: 30, min: 7, description: 'Days between the warning email and that deletion. People already warned keep the date in their email.', kinds: ['unusedAccounts'] },
  { name: 'emptyCompanyMonths', label: 'Companies with nobody left (months)', defaultValue: 12, min: 3, description: 'Months a company account stays after the last person has left it and no invite is open. Its quote requests follow the leads period.', kinds: ['companies'] },
]

const field = ({ name, label, defaultValue, min, description }: Period): NumberField => ({
  name,
  label,
  type: 'number',
  required: true,
  defaultValue,
  min,
  admin: { description, step: 1 },
  validate: (value: unknown, { siblingData }: { siblingData: unknown }) => {
    if (!Number.isInteger(value) || (value as number) < min) return `Use a whole number, ${min} or more.`
    const { tier1Months } = siblingData as { tier1Months?: number }
    if (name === 'tier2Months' && (value as number) <= (tier1Months ?? 0)) return 'The record must stay longer than the papers.'
    return true
  },
})

// The periods as they are stored, never as a hook is given them. Before the first save the defaults hold. Anything that is
// not a whole number refuses the save.
const stored = async (req: PayloadRequest) => {
  const { rows } = await (await requireTx(req)).execute<Record<string, unknown>>(sql`SELECT * FROM retention_settings`)
  if (rows.length > 1) throw new Error('retention_settings has more than one row')
  const column = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
  const entries = PERIODS.map(({ name, defaultValue }) => [name, rows[0] ? Number(rows[0][column(name)] ?? NaN) : defaultValue] as const)
  if (!entries.every(([, value]) => Number.isInteger(value))) throw new Error('a retention period could not be read')
  return Object.fromEntries(entries) as Periods
}

// Two Admins saving at once would each compare with the same old periods. The lock makes the second wait and read the new
// ones; reading goes on. On the table, not the row: before the first save there is no row.
const before = new WeakMap<PayloadRequest, Periods>() // for the hook after the write; Payload replaces `req.context` on the way
const oneAtATime: GlobalBeforeOperationHook = async ({ args, global, operation, overrideAccess, req }) => {
  if (operation === 'update' || operation === 'restoreVersion') {
    if (!overrideAccess && !(await global.access.update({ req }))) throw new Forbidden(req.t) // before the lock, as in SiteSettings.ts
    await (await requireTx(req)).execute(sql`LOCK TABLE retention_settings IN SHARE ROW EXCLUSIVE MODE`)
    before.set(req, await stored(req))
  }
  return args
}

// Guard 2: a shorter period is saved only with the number of rows the next run would then delete. The refusal says the
// number, so the first save shows it and the second one, with the number typed, goes through. After the write, because
// restoring an old version runs no earlier hook; an error here undoes the whole save. A restore has no place to type a
// number, so one with a shorter period is refused. Our own server code (`overrideAccess`) is not asked.
const askForNumber: GlobalAfterChangeHook = async ({ data, doc, overrideAccess, req }) => {
  if (overrideAccess) return doc
  const [old, periods] = [before.get(req), await stored(req)]
  if (!old) throw new Error('the old retention periods are not known')
  const shorter = PERIODS.filter(({ name }) => periods[name] < old[name])
  if (!shorter.length) return doc
  if (req.context.isRestoringVersion) {
    throw new APIError('This version has a shorter period, so it cannot be restored. Change the period in the settings, where the number of rows it deletes is shown first.', 400)
  }
  const tx = await requireTx(req)
  const now = new Date()
  const lines: { words: string; n: number }[] = []
  for (const kind of new Set(shorter.flatMap((p) => p.kinds))) lines.push({ words: RULES[kind].words, n: await countDue(tx, kind, now, periods) })
  const total = lines.reduce((sum, l) => sum + l.n, 0)
  if (data.confirmRows === total) return doc
  const warned = shorter.some((p) => p.name === 'dormantAccountMonths') ? ` It would also send the warning email to ${await countDue(tx, 'warnings', now, periods)} unused account(s), which are deleted later.` : ''
  // The number first: the panel cuts a long message short.
  const message = `If this is right, type ${total} here and save again. With the shorter period the next run would delete ${total} row(s) for ever (${lines.map((l) => `${l.words}: ${l.n}`).join('; ')}).${warned}`
  throw new ValidationError({ global: 'retention-settings', errors: [{ label: ROWS, path: 'confirmRows', message }] })
}

// How long personal data is kept. Read by the deletion jobs, so Admin only, behind 2-step (guard 4).
export const RetentionSettings: GlobalConfig = {
  slug: 'retention-settings',
  versions: true,
  access: { read: adminOnly, update: adminOnly, readVersions: adminOnly },
  hooks: { beforeOperation: [wholeDoc, oneAtATime], afterChange: [askForNumber] },
  fields: [
    ...PERIODS.map(field),
    {
      name: 'confirmRows',
      label: ROWS,
      type: 'number',
      virtual: true, // never stored
      hooks: { afterRead: [() => null] }, // empties the box after a save, so the number cannot be sent twice
      admin: {
        readOnly: false, // Payload greys out virtual fields otherwise
        step: 1,
        description: 'Only when you make a period shorter: save once to see how many rows the next run would delete, then type that number here and save again.',
      },
    },
  ],
}
