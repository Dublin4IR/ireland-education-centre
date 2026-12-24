import { pbkdf2 } from 'node:crypto'
import { promisify } from 'node:util'
import { sql } from '@payloadcms/db-postgres'
import { APIError, AuthenticationError, LockedAuth, type CollectionAfterLoginHook, type CollectionBeforeOperationHook, type Payload, type PayloadRequest } from 'payload'
import { countSignIn, TOO_MANY } from '../db/formRate'
import { currentTx, requireTx } from '../db/tables'
import { cleanEmail } from './rules'

// Payload counts a wrong password after checking it, so 100 sent at the same moment were all checked. Here a try is
// counted before the check. `src/db/staleWrites.ts` drops Payload's own count of the same try and lets the last allowed
// try see past the lock it set itself. A right password then clears the count (Payload's own reset).
export const MAX_TRIES = 20
export const LOCK_TIME = 10 * 60 * 1000

type Login = 'users' | 'accounts'

export const jsonOnly = (req: PayloadRequest) => {
  if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') throw new APIError('Send JSON.', 415)
}

// The rest is refused by Payload with a 400 and never compared, so it is no try.
const loginTry = ({ args, operation }: { args: unknown; operation: string }) => {
  const { email, password } = (args as { data?: Record<string, unknown> }).data ?? {}
  return operation === 'login' && cleanEmail(email) && typeof password === 'string' && password.trim() ? { email: cleanEmail(email), password } : null
}

// Payload's own login and reset-password routes. Not our code that signs somebody in by itself: that has no visitor to judge,
// or another route, whose collection is another one.
const fromRoute = ({ slug }: { slug: string }, req: PayloadRequest) => req.routeParams?.collection === slug

// Both routes sign the browser in, so another site must not call them with a login of its own choosing. A program sends no
// Origin. The admin screen sends a form, so only `accounts` takes nothing but JSON. First of all hooks: nothing is counted yet.
export const refuseOtherSites: CollectionBeforeOperationHook = ({ collection, operation, req }) => {
  if ((operation !== 'login' && operation !== 'resetPassword') || !fromRoute(collection, req)) return
  const origin = req.headers.get('origin')
  if (origin !== null && !req.payload.config.csrf.includes(origin)) throw new APIError('Please use our own site for this.', 403)
  if (collection.slug === 'accounts') jsonOnly(req)
}

// The limits of one visitor address (src/db/formRate.ts), before anything is hashed or logged. The first staff member signs in
// inside a transaction, where this would take a second connection: not counted.
export const countVisitor: CollectionBeforeOperationHook = async (hook) => {
  const { collection, context, req } = hook
  const login = loginTry(hook)
  if (!login || !fromRoute(collection, req) || (await currentTx(req))) return
  const giveBack = await countSignIn(req, `${collection.slug} ${login.email}`)
  if (!giveBack) {
    req.responseHeaders = new Headers([...(req.responseHeaders ?? []), ['Retry-After', '3600']])
    throw new APIError(TOO_MANY, 429)
  }
  context.giveBackVisit = giveBack
}
// Inside the login's transaction, so a login that still fails gives nothing back.
export const giveBackVisit: CollectionAfterLoginHook = async ({ context, req }) => {
  const giveBack = context.giveBackVisit as Awaited<ReturnType<typeof countSignIn>> | undefined
  if (giveBack) await giveBack(await requireTx(req))
}

// The 20th try sets the lock before it is checked; a try while locked is not counted and not compared.
export const countTry: CollectionBeforeOperationHook = async (hook) => {
  const { collection, context, req } = hook
  const login = loginTry(hook)
  if (!login) return
  const table = sql.identifier(collection.slug)
  // The first staff member is made and signed in inside one transaction: only that one sees the row.
  const { rows } = await ((await currentTx(req)) ?? req.payload.db.drizzle).execute<{ counted: boolean }>(sql`
    WITH counted AS (
      UPDATE ${table} SET
        login_attempts = CASE WHEN lock_until IS NULL THEN coalesce(login_attempts, 0) ELSE 0 END + 1,
        lock_until = CASE WHEN lock_until IS NULL AND login_attempts >= ${MAX_TRIES - 1} THEN now() + make_interval(secs => ${LOCK_TIME / 1000}) END
      WHERE email = ${login.email} AND (lock_until IS NULL OR lock_until <= now()) RETURNING id
    )
    SELECT EXISTS (SELECT 1 FROM counted) AS counted FROM ${table} WHERE email = ${login.email}`)
  if (rows[0]?.counted) {
    context.tryCounted = true
    return
  }
  // Refused here and not left to Payload: the lock could end before it looks. Hashed all the same, so the time taken
  // does not tell who has an account.
  await promisify(pbkdf2)(login.password, 'no-account', req.payload.config.auth.passwordHashIterations, 32, 'sha256')
  throw rows[0] ? new LockedAuth(req.t) : new AuthenticationError(req.t)
}

// For a right password that did not sign anybody in, so nothing cleared the count. At most 20 tries are under way, so
// without this one there were fewer than 20 wrong ones, and a lock at 20 goes too.
export const giveBackTry = (payload: Payload, login: Login, email: unknown) =>
  payload.db.drizzle.execute(sql`
    UPDATE ${sql.identifier(login)} SET login_attempts = login_attempts - 1, lock_until = CASE WHEN login_attempts < ${MAX_TRIES} THEN lock_until END
    WHERE email = ${cleanEmail(email)} AND login_attempts > 0`)

// `row` as the request that holds a counted try may see it. A lock below 20 tries is the one of the 2-step codes: it stays.
export const seePastOwnLock = (req: Partial<PayloadRequest> | undefined, row: Record<string, unknown>) => {
  if (req?.context?.tryCounted && Number(row.loginAttempts) >= MAX_TRIES) row.lockUntil = null
}
