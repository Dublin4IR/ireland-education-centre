import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import type { CollectionAfterLoginHook, CollectionBeforeOperationHook, PayloadRequest } from 'payload'
import { currentTx } from './db/tables'

// Payload has no hook for a failed sign-in, so a row is written as failed before the password is checked and
// turned into a success once the login went through. Every path counts: REST, GraphQL and the Local API.
// "Success" means the password was accepted; the 2-step code comes after it.
// One row per try. The limit per visitor address (`countVisitor`) comes first, so a refused try writes none.

type Login = { table: 'users' | 'accounts'; column: 'user_id' | 'account_id' }

// A failed write must never break the login. Inside a login transaction, db.transaction is a savepoint, so an
// error does not spoil the login's own writes (and no second connection is needed).
const write = async (req: PayloadRequest, query: ReturnType<typeof sql>): Promise<{ id: string }[]> => {
  try {
    const db = (await currentTx(req)) ?? (req.payload.db as unknown as PostgresAdapter).drizzle
    return (await db.transaction((tx) => tx.execute(query))).rows as { id: string }[]
  } catch (error) {
    // Only the code: the full error carries the query values, so the email.
    const code = (error as { cause?: { code?: string } }).cause?.code
    req.payload.logger.error(`signin_log write failed (${code ?? 'unknown'})`)
    return []
  }
}

export const signInLog = ({ table, column }: Login) => {
  const beforeOperation: CollectionBeforeOperationHook = async ({ args, operation, req }) => {
    // Asking a signed-in person for their password again is not a sign-in (src/accounts/endpoints.ts).
    if (operation !== 'login' || req.context.passwordCheckOnly) return args
    const { email } = (args as { data: { email?: unknown } }).data
    const known = typeof email === 'string' ? email.toLowerCase().trim() : null
    const [row] = await write(
      req,
      sql`INSERT INTO signin_log (${sql.identifier(column)}, success)
          VALUES ((SELECT id FROM ${sql.identifier(table)} WHERE email = ${known}), false) RETURNING id`,
    )
    req.context.signInLogId = row?.id
    return args
  }
  const afterLogin: CollectionAfterLoginHook = async ({ req, user }) => {
    const col = sql.identifier(column)
    const id = (req.context.signInLogId as string | undefined) ?? null
    const marked = await write(req, sql`UPDATE signin_log SET success = true WHERE id = ${id} AND ${col} = ${user.id} RETURNING id`)
    // A password reset signs the person in without the login operation.
    if (!marked.length) await write(req, sql`INSERT INTO signin_log (${col}, success) VALUES (${user.id}, true)`)
    return user
  }
  return { beforeOperation, afterLogin }
}
