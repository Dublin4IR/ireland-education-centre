import { sql } from '@payloadcms/db-postgres'
import type { TaskConfig } from 'payload'

// Doc 07 4.7: form counters are kept for a day, the sign-in log and the rows of deleted student files for `signinLogMonths`.
export const clearOldLogs: TaskConfig<'clear-old-logs'> = {
  slug: 'clear-old-logs',
  retries: 2,
  handler: async ({ req: { payload } }) => {
    const { signinLogMonths } = await payload.findGlobal({ slug: 'retention-settings' })
    await payload.db.drizzle.execute(sql`DELETE FROM form_rate WHERE hour < now() - interval '1 day'`)
    await payload.db.drizzle.execute(sql`DELETE FROM signin_log WHERE at < now() - make_interval(months => ${signinLogMonths}::int)`)
    // The one row kept for each deleted student file (doc 07 4.7), for as long as sign-ins.
    await payload.db.drizzle.execute(sql`DELETE FROM document_access_log WHERE action = 'delete' AND at < now() - make_interval(months => ${signinLogMonths}::int)`)
    return { output: {} }
  },
}

// Students who never confirmed their email (system design 5). Signing up again restarts the clock.
// One statement, so a person confirming at this very moment is either deleted or kept, never half of each.
// An unconfirmed account cannot sign in, so it owns nothing but its sign-in tries. No cap on the number: a wave of
// fake sign-ups is exactly when this has to run.
export const unconfirmedAccounts: TaskConfig<'unconfirmed-accounts'> = {
  slug: 'unconfirmed-accounts',
  retries: 2,
  handler: async ({ req: { payload } }) => {
    const { unconfirmedAccountDays } = await payload.findGlobal({ slug: 'retention-settings' })
    await payload.db.drizzle.execute(sql`
      WITH gone AS (
        DELETE FROM accounts
        WHERE kind = 'student' AND _verified = false AND created_at < now() - make_interval(days => ${unconfirmedAccountDays}::int)
        RETURNING id
      )
      DELETE FROM signin_log WHERE account_id IN (SELECT id FROM gone)`)
    return { output: {} }
  },
}
