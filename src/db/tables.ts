import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { bigint, boolean, index, pgTable, timestamp, uuid } from '@payloadcms/db-postgres/drizzle/pg-core'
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

// Who reset whose 2-step login, and when (D-135). Two Admins and rare resets: no index needed.
const totpResetLog = pgTable('totp_reset_log', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  userId: uuid('user_id').notNull(),
  resetBy: uuid('reset_by').notNull(),
  at: timestamp('at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
})

type SchemaHook = NonNullable<NonNullable<Parameters<typeof import('@payloadcms/db-postgres').postgresAdapter>[0]>['afterSchemaInit']>[number]
export const staffTables: SchemaHook = ({ schema }) => {
  Object.assign(schema.tables, { signin_log: signinLog, totp_reset_log: totpResetLog })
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
