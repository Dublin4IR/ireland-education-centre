import type { GlobalConfig, NumberField } from 'payload'
import { adminOnly } from '../access'

// Each period has its own minimum against a typing slip, 7 where 72 was meant (doc 07 4.6, guard 1).
const period = (name: string, defaultValue: number, min: number, description: string): NumberField => ({
  name,
  type: 'number',
  required: true,
  defaultValue,
  min,
  admin: { description, step: 1 },
  validate: (value: unknown, { siblingData }: { siblingData: unknown }) => {
    if (!Number.isInteger(value) || (value as number) < min) return `Use a whole number, ${min} or more.`
    const { tier1Months } = siblingData as { tier1Months?: number }
    if (name === 'tier2Months' && (value as number) <= (tier1Months ?? 0)) return 'Tier 2 must be longer than tier 1.'
    return true
  },
})

// How long personal data is kept. Read by the deletion jobs, so Admin only, behind 2-step (guard 4).
export const RetentionSettings: GlobalConfig = {
  slug: 'retention-settings',
  versions: true,
  access: { read: adminOnly, update: adminOnly, readVersions: adminOnly },
  fields: [
    period('tier1Months', 12, 6, 'Months after a case closes until its papers are deleted.'),
    period('tier2Months', 72, 24, 'Months after a case closes until the thin record and enrolment proof are deleted.'),
    period('leadsMonths', 12, 3, 'Months until a lead nobody acted on is deleted.'),
    period('unconfirmedAccountDays', 30, 7, 'Days until an account with no confirmed email is deleted.'),
    period('signinLogMonths', 12, 3, 'Months the sign-in log is kept.'),
    period('dormantAccountMonths', 24, 12, 'Months without sign-in until an account is deleted.'),
    period('dormantWarningDays', 30, 7, 'Days between the warning email and that deletion.'),
  ],
}
