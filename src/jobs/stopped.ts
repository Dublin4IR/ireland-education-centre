import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { bigint, check, integer, jsonb, pgTable, timestamp, uniqueIndex, uuid, varchar } from '@payloadcms/db-postgres/drizzle/pg-core'
import { APIError, Forbidden, UnauthorizedError, type Payload, type TaskConfig } from 'payload'
import { post } from '../accounts/endpoints'
import { deleteExpiredInvites } from '../companies/data'
import type { Db } from '../consultations/slots'
import { deleteOldLeads } from '../leads/data'
import { leadEmails } from '../leads/emails'
import { canUsePrivacyTool } from '../leads/rules'
import { logCleanUp } from './cleanUp'
import { RULES, TooManyToDelete, type Counts, type Kind } from './due'
import { deleteEmptyCompanies, deleteOldCases, deleteOldPapers, deleteUnusedAccounts } from './retention'

// Runs that stopped at the cap (doc 07 4.6 guard 3), and the Admin's confirmation. Counts and the staff member's id only.
// One waiting row for each job: the next stop overwrites it, a run that goes through removes it. A confirmed row stays as the
// record of who allowed it and when.
const stoppedRuns = pgTable(
  'stopped_runs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    job: varchar('job').notNull(),
    at: timestamp('at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    counts: jsonb('counts').notNull(),
    total: integer('total').notNull(), // the number to type
    confirmedBy: uuid('confirmed_by'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true, precision: 3 }),
  },
  (t) => [
    uniqueIndex('stopped_runs_waiting_idx').on(t.job).where(sql`${t.confirmedAt} IS NULL`),
    check('stopped_runs_confirmed_check', sql`(${t.confirmedAt} IS NULL) = (${t.confirmedBy} IS NULL)`),
  ],
)
export const stoppedRunsTable: PostgresAdapter['afterSchemaInit'][number] = ({ schema }) => {
  Object.assign(schema.tables, { stopped_runs: stoppedRuns })
  return schema
}

type Run = (payload: Payload, now?: Date, allowed?: Counts) => Promise<Partial<Record<Kind, number>>>
export const CLEAN_UPS = {
  'delete-old-leads': { title: 'Old leads clean-up', run: deleteOldLeads },
  'delete-old-papers': { title: 'Old application papers clean-up', run: deleteOldPapers },
  'delete-old-cases': { title: 'Old application records clean-up', run: deleteOldCases },
  'unused-accounts': { title: 'Unused accounts clean-up', run: deleteUnusedAccounts },
  'empty-companies': { title: 'Empty companies clean-up', run: deleteEmptyCompanies },
} satisfies Record<string, { title: string; run: Run }>
export type CleanUp = keyof typeof CLEAN_UPS

// A run over the cap deletes nothing, is noted for the screen, emails every active Admin the counts (no names), and fails, so
// Vercel shows it.
export const runCleanUp = async (payload: Payload, job: CleanUp, allowed?: Counts) => {
  const { title, run } = CLEAN_UPS[job]
  const db = payload.db.drizzle
  try {
    const done = await (run as Run)(payload, new Date(), allowed)
    logCleanUp(payload, job, done)
    await db.execute(sql`DELETE FROM stopped_runs WHERE job = ${job} AND confirmed_at IS NULL`)
    return done
  } catch (error) {
    if (!(error instanceof TooManyToDelete)) throw error
    const { counts } = error
    const total = Object.values(counts).reduce((sum, c) => sum + c.found, 0)
    await db.execute(sql`
      INSERT INTO stopped_runs (job, counts, total) VALUES (${job}, ${JSON.stringify(counts)}::jsonb, ${total})
      ON CONFLICT (job) WHERE confirmed_at IS NULL DO UPDATE SET at = now(), counts = excluded.counts, total = excluded.total`)
    const { docs } = await payload.find({ collection: 'users', where: { role: { equals: 'admin' }, deactivatedAt: { exists: false } }, pagination: false, depth: 0 })
    const to = docs.map(({ email }) => email)
    const told = to.length > 0 && (await payload.sendEmail({ to, ...leadEmails.cleanUpPaused(title, counts) }).then(() => true, () => false))
    if (!told) payload.logger.error(`${job} was paused by its cap and Admin could not be emailed`) // it still fails below
    throw new Error(error.message, { cause: error }) // counts only
  }
}

// Started nightly by vercel.json. No retries: the five-minute queue run would send that email again and again; tomorrow's run
// looks again. Expired company invites go with the leads job but are not capped: each one is a link that ended over a week
// ago, and a paused leads run must not keep them.
export const cappedCleanUps = (Object.keys(CLEAN_UPS) as CleanUp[]).map(
  (slug): TaskConfig<CleanUp> => ({
    slug,
    retries: 0,
    handler: async ({ req: { payload } }) => {
      if (slug === 'delete-old-leads') logCleanUp(payload, slug, { expiredInvites: await deleteExpiredInvites(payload.db.drizzle) })
      await runCleanUp(payload, slug)
      return { output: {} }
    },
  }),
)

export type StoppedRun = { id: string; job: CleanUp; at: string; counts: Counts; total: number; confirmed_at: string | null; confirmed_by: string | null }
// The waiting ones, and the newest confirmations.
export const stoppedRunsOf = async (db: Db) =>
  (
    await db.execute<StoppedRun>(sql`
      SELECT r.id, r.job, r.at, r.counts, r.total, r.confirmed_at, u.name AS confirmed_by FROM stopped_runs r LEFT JOIN users u ON u.id = r.confirmed_by
      ORDER BY r.confirmed_at DESC NULLS FIRST, r.id DESC LIMIT 50`)
  ).rows

// Admin with 2-step only.
export const canConfirmRuns = canUsePrivacyTool

const whole = (value: unknown, digits: number) => (new RegExp(`^\\d{1,${digits}}$`).test(typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '') ? Number(value) : null)

// Allows one stopped run, once, and does it at once: the confirmation is used up before anything is deleted, so it can never
// lie around for another night. What may go is what was counted then, taken from our own row and never from the request; if more
// is due by now, the run stops again.
export const confirmStoppedRun = post('/stopped-runs/confirm', async (req, body) => {
  if (!req.user) throw new UnauthorizedError(req.t)
  if (!canConfirmRuns(req.user)) throw new Forbidden(req.t)
  const { payload } = req
  const [id, number] = [whole(body.run, 15), whole(body.number, 9)] // what each column can hold
  if (id === null || number === null) throw new APIError('Type the number shown, in digits.', 400)
  // One statement, so of two clicks at once one gets it.
  const { rows } = await payload.db.drizzle.execute<{ job: CleanUp; counts: Counts }>(sql`
    UPDATE stopped_runs SET confirmed_by = ${req.user.id}, confirmed_at = now() WHERE id = ${id} AND confirmed_at IS NULL AND total = ${number} RETURNING job, counts`)
  if (!rows[0]) {
    const { rowCount } = await payload.db.drizzle.execute(sql`SELECT 1 FROM stopped_runs WHERE id = ${id} AND confirmed_at IS NULL`)
    if (rowCount) throw new APIError('That is not the number of this run. Reload the page: it may have changed.', 400)
    throw new APIError('This run is not waiting any more. Reload the page.', 409)
  }
  const { job, counts } = rows[0]
  payload.logger.info({ msg: 'a stopped clean-up was confirmed', job, number, by: req.user.id })
  try {
    const done = await runCleanUp(payload, job, counts)
    return Response.json({ message: `Done. ${Object.entries(done).map(([kind, n]) => `${RULES[kind as Kind].words}: ${n}`).join('; ')}.` })
  } catch (error) {
    if ((error as Error).cause instanceof TooManyToDelete) throw new APIError('More rows are due now than you confirmed, so nothing was deleted. Reload the page to see the new number.', 409)
    payload.logger.error({ msg: 'a confirmed clean-up did not finish', job, kind: (error as Error).name })
    throw new APIError('The run did not finish. What was not deleted is tried again tonight.', 500, null, true)
  }
})
