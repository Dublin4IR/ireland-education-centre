import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { bigint, boolean, check, index, jsonb, pgTable, timestamp, uuid, varchar } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { PayloadRequest } from 'payload'

// Tables outside Payload's collections (doc 07 4.7). No foreign keys: the deletion jobs clear them.

// One row per sign-in. No IP, no email. Both ids null = a try with an email nobody has.
const signinLog = pgTable(
  'signin_log',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid('user_id'),
    accountId: uuid('account_id'),
    at: timestamp('at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    success: boolean('success').notNull(),
  },
  (t) => [index('signin_log_user_id_at_idx').on(t.userId, t.at), index('signin_log_account_id_at_idx').on(t.accountId, t.at)],
)

// What an Admin changed on a colleague's login, and when (D-135): the 2-step code, the password or the email, or that
// the Admin made the person. Never a name, an address or a password. Written by `logStaffChange` in src/staff/resetTotp.ts. Few and rare: no index needed.
const totpResetLog = pgTable('totp_reset_log', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  userId: uuid('user_id').notNull(),
  resetBy: uuid('reset_by').notNull(),
  at: timestamp('at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  action: varchar('action').notNull().default('code'),
}, (t) => [check('totp_reset_log_action_check', sql`${t.action} IN ('code', 'password', 'email', 'created')`)])

// Who exported or deleted a person's data on the staff privacy screen, and when. After a delete it must not lead back to the person:
// no name, no address, no hash of one. The reference is what the Admin typed; the check is the same as `referenceError` in
// src/leads/rules.ts. Written and read in src/leads/data.ts; nothing changes or deletes a row. Read by its newest ids: no index needed.
const privacyLog = pgTable(
  'privacy_log',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    at: timestamp('at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    userId: uuid('user_id').notNull(), // the Admin
    action: varchar('action').notNull(), // export, delete
    format: varchar('format'), // of an export
    accountId: uuid('account_id'), // null: no account with that address
    counts: jsonb('counts'), // only when quotes and sign-ups alone were deleted
    reference: varchar('reference').notNull(),
  },
  (t) => [check('privacy_log_reference_check', sql`${t.reference} ~ '^[A-Za-z0-9/_-]{3,30}$' AND ${t.reference} ~ '[0-9]'`)],
)

type SchemaHook = NonNullable<NonNullable<Parameters<typeof import('@payloadcms/db-postgres').postgresAdapter>[0]>['afterSchemaInit']>[number]
export const staffTables: SchemaHook = ({ schema }) => {
  Object.assign(schema.tables, { signin_log: signinLog, totp_reset_log: totpResetLog, privacy_log: privacyLog })
  return schema
}

// The transaction this request is in, if any.
export const currentTx = async (req: PayloadRequest) => {
  const id = await req.transactionID
  return id ? (req.payload.db as unknown as PostgresAdapter).sessions[id]?.db : undefined
}

// Payload quietly falls back to no transaction, and a row lock taken outside one is released at once.
export const requireTx = async (req: PayloadRequest) => {
  const tx = await currentTx(req)
  if (!tx) throw new Error('This change must run inside a transaction')
  return tx
}
