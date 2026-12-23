import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import type { Payload, TaskConfig } from 'payload'
import { RULES, type Periods } from './due'

// The only count of what a clean-up removed: Payload deletes the row of a finished job. Numbers only, never who or what.
// One line of text, because Vercel shows each printed line by itself: a search for "clean-up finished" then finds the numbers.
export const logCleanUp = (payload: Payload, job: string, removed: Record<string, number>) => payload.logger.info(`clean-up finished: ${job} ${JSON.stringify(removed)}`)

// Doc 07 4.7: form counters are kept for a day, the sign-in log and the rows of deleted student files for `signinLogMonths`.
export const clearOldLogs: TaskConfig<'clear-old-logs'> = {
  slug: 'clear-old-logs',
  retries: 2,
  handler: async ({ req: { payload } }) => {
    const [now, periods] = [new Date(), (await payload.findGlobal({ slug: 'retention-settings' })) as Periods]
    const remove = async (rows: SQL) => (await payload.db.drizzle.execute(sql`DELETE FROM ${rows}`)).rowCount ?? 0
    logCleanUp(payload, 'clear-old-logs', {
      formCounters: await remove(sql`form_rate WHERE hour < now() - interval '1 day'`),
      signinLog: await remove(sql`signin_log WHERE ${RULES.signinLog.where(now, periods)}`),
      fileLog: await remove(sql`document_access_log WHERE ${RULES.fileLog.where(now, periods)}`),
    })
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
    const periods = (await payload.findGlobal({ slug: 'retention-settings' })) as Periods
    const { rows } = await payload.db.drizzle.execute<{ n: number }>(sql`
      WITH gone AS (
        DELETE FROM accounts
        WHERE ${RULES.unconfirmed.where(new Date(), periods)}
        RETURNING id
      ), tries AS (
        DELETE FROM signin_log WHERE account_id IN (SELECT id FROM gone)
      )
      SELECT count(*)::int AS n FROM gone`)
    logCleanUp(payload, 'unconfirmed-accounts', { unconfirmed: rows[0].n })
    return { output: {} }
  },
}
