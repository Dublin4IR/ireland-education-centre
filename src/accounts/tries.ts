import { pbkdf2 } from 'node:crypto'
import { promisify } from 'node:util'
import { sql } from '@payloadcms/db-postgres'
import { APIError, AuthenticationError, LockedAuth, UnverifiedEmail, type CollectionAfterErrorHook, type CollectionAfterLoginHook, type CollectionAfterOperationHook, type CollectionBeforeOperationHook, type Payload, type PayloadRequest } from 'payload'
// Payload does not export its reader of stored hashes, and there are three formats of them. After an upgrade that moves the
// file, the type check fails here.
import { authenticateLocalStrategy } from '../../node_modules/payload/dist/auth/strategies/local/authenticate.js'
import { clearSignIns, countSignIn, TOO_MANY } from '../db/formRate'
import { currentTx, requireTx } from '../db/tables'
import { siteUrl } from '../siteUrl'
import { cleanEmail } from './rules'

// Payload counts a wrong password after checking it, so 100 sent at the same moment were all checked. Here a try is
// counted before the check. `src/db/staleWrites.ts` drops Payload's own count of the same try and lets the last allowed
// try see past the lock it set itself. A right password then clears the count (Payload's own reset).
export const MAX_TRIES = 20
export const LOCK_TIME = 10 * 60 * 1000

type Login = 'users' | 'accounts'

// Both logins. `Secure` only on https, or nobody could sign in on their own computer.
export const COOKIES = { sameSite: 'Lax' as const, secure: siteUrl.startsWith('https://') }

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
  const giveBack = await countSignIn(req, passwordsOf(collection.slug as Login, login.email))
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

// The names under which tries per address are counted.
const passwordsOf = (login: Login, email: string) => `${login} ${email}`
export const codesOf = (id: string) => `2-step ${id}`
// Somebody was let in again: what they used up of their tries counts no more, from any address. In the transaction of the change,
// after the login row is written: a sign-in locks the two in that order as well.
export const clearVisits = (db: Parameters<typeof clearSignIns>[0], payload: Payload, login: Login, { id, email }: { id: string; email: unknown }) =>
  clearSignIns(db, payload, [passwordsOf(login, cleanEmail(email)), ...(login === 'users' ? [codesOf(id)] : [])])

// "Force Unlock". Payload runs this only after it asked who may, found the person and committed.
export const clearAfterUnlock: CollectionAfterOperationHook = async ({ args, collection, operation, req, result }) => {
  if (operation !== 'unlock' || !result) return result
  const email = cleanEmail((args as { data: { email?: unknown } }).data.email)
  const db = (await currentTx(req)) ?? req.payload.db.drizzle
  const { rows } = await db.execute<{ id: string }>(sql`SELECT id FROM ${sql.identifier(collection.slug)} WHERE email = ${email}`)
  if (rows[0]) await clearVisits(db, req.payload, collection.slug as Login, { id: rows[0].id, email })
  return result
}

// A new password by the link in the email. Payload runs this only after it committed the new one. Not the tries of the 2-step codes:
// whoever reads the mailbox of a colleague could guess codes without end.
export const clearAfterReset: CollectionAfterOperationHook = async ({ collection, operation, req, result }) => {
  if (operation === 'resetPassword' && req.user?.email) await clearSignIns(req.payload.db.drizzle, req.payload, [passwordsOf(collection.slug as Login, cleanEmail(req.user.email))])
  return result
}

// The 20th try sets the lock before it is checked; a try while locked is not counted (no row comes back) and not compared.
const countOne = (login: Login, who: ReturnType<typeof sql>) => sql`
  UPDATE ${sql.identifier(login)} SET
    login_attempts = CASE WHEN lock_until IS NULL THEN coalesce(login_attempts, 0) ELSE 0 END + 1,
    lock_until = CASE WHEN lock_until IS NULL AND login_attempts >= ${MAX_TRIES - 1} THEN now() + make_interval(secs => ${LOCK_TIME / 1000}) END
  WHERE ${who} AND (lock_until IS NULL OR lock_until <= now()) RETURNING id, hash, salt`

export const countTry: CollectionBeforeOperationHook = async (hook) => {
  const { collection, context, req } = hook
  const login = loginTry(hook)
  if (!login) return
  // The first staff member is made and signed in inside one transaction: only that one sees the row.
  const db = (await currentTx(req)) ?? req.payload.db.drizzle
  const { rows } = await db.execute<{ id: string }>(countOne(collection.slug as Login, sql`email = ${login.email}`))
  if (rows[0]) {
    context.tryCounted = rows[0].id
    return
  }
  // Refused here and not left to Payload: the lock could end before it looks. Hashed all the same, so the time taken
  // does not tell who has an account, and neither does the answer.
  await promisify(pbkdf2)(login.password, 'no-account', req.payload.config.auth.passwordHashIterations, 32, 'sha256')
  throw new AuthenticationError(req.t)
}

// For a right password that did not sign anybody in, so nothing cleared the count. At most 20 tries are under way, so
// without this one there were fewer than 20 wrong ones, and a lock at 20 goes too.
const giveBackTry = (payload: Payload, login: Login, id: string) =>
  payload.db.drizzle.execute(sql`
    UPDATE ${sql.identifier(login)} SET login_attempts = login_attempts - 1, lock_until = CASE WHEN login_attempts < ${MAX_TRIES} THEN lock_until END
    WHERE id = ${id} AND login_attempts > 0`)

// Is this the present password of this row? By its id: the address may be somebody else's by now. A wrong one counts like one
// at the login; no session is made and no sign-in is logged. Gives the hash it was compared with, or null. The write that
// follows must ask for that same hash, or a password reset landing in between is undone by someone who knows only the old
// password. Never call it inside a transaction: the count would go with the refusal, and it would take a second connection.
export const checkPresent = async (payload: Payload, login: Login, id: string, password: unknown): Promise<string | null> => {
  if (typeof password !== 'string' || !password.trim()) return null
  const { rows } = await payload.db.drizzle.execute<{ hash: string; salt: string }>(countOne(login, sql`id = ${id}`))
  if (!rows[0] || !(await isPassword(payload, rows[0], password))) return null
  await giveBackTry(payload, login, id)
  return rows[0].hash
}

export const isPassword = async (payload: Payload, { hash, salt }: { hash?: unknown; salt?: unknown }, password: string): Promise<boolean> =>
  !!(await authenticateLocalStrategy({ doc: { hash, salt }, password, passwordHashIterations: payload.config.auth.passwordHashIterations } as unknown as Parameters<typeof authenticateLocalStrategy>[0]))

// "Locked" says that the email has an account. So does "not confirmed": sign up with someone's address and your own
// password, then sign in, and only an address with a confirmed account would say "wrong password".
export const sameAnswer: CollectionAfterErrorHook = async ({ collection, error, req }) => {
  if (!(error instanceof LockedAuth || error instanceof UnverifiedEmail)) return
  const id = req.context.tryCounted as string | undefined
  if (error instanceof UnverifiedEmail && id) await giveBackTry(req.payload, collection.slug as Login, id) // the password was right
  return { response: { errors: [{ message: req.t('error:emailOrPasswordIncorrect') }] }, status: 401 }
}

// `row` as the request that holds a counted try may see it. A lock below 20 tries is the one of the 2-step codes: it stays.
export const seePastOwnLock = (req: Partial<PayloadRequest> | undefined, row: Record<string, unknown>) => {
  if (req?.context?.tryCounted && Number(row.loginAttempts) >= MAX_TRIES) row.lockUntil = null
}
