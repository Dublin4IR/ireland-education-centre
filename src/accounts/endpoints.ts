import { sql } from '@payloadcms/db-postgres'
import { createHash, randomBytes } from 'node:crypto'
import { APIError, generateExpiredPayloadCookie, UnauthorizedError, ValidationError, type Endpoint, type Payload, type PayloadRequest } from 'payload'
import { email as checkEmail } from 'payload/shared'
import { accountId } from '../access'
import { overLimit, TOO_MANY } from '../db/formRate'
import { newAddressToken } from '../email/kinds'
import { mail, mailNow } from '../email/mail'
import { later } from '../later'
import type { Account } from '../payload-types'
import { deletePerson } from './deletePerson'
import { emails } from './emails'
import { fileAnswer } from './exportPdf'
import { exportPerson } from './exportPerson'
import { birthDateError, cleanEmail, nameError, OTHER_PAGE, passwordError } from './rules'
import { checkPresent, jsonOnly, MAX_TRIES } from './tries'

type Body = Record<string, unknown>

// One answer for every form that takes an email, whether or not it has an account.
const SENT = { message: 'If everything is right, an email is on its way. Please check your inbox.' }

export const invalid = (errors: Record<string, string | null>) => {
  const found = Object.entries(errors).flatMap(([path, message]) => (message ? [{ path, message }] : []))
  if (found.length) throw new ValidationError({ collection: 'accounts', errors: found })
}

export const emailError = (email: string, req: PayloadRequest): string | null =>
  email.length > 254 || checkEmail(email, { req, required: true } as Parameters<typeof checkEmail>[1]) !== true ? 'Enter a valid email address.' : null

// JSON only: a page on another site cannot send that with the visitor's cookie unless CORS allows it, and it does not.
export const post = (path: string, handler: (req: PayloadRequest, body: Body) => Promise<Response>): Endpoint => ({
  path,
  method: 'post',
  handler: async (req) => {
    jsonOnly(req)
    const body: unknown = await req.json?.().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new APIError('Invalid JSON.', 400)
    return handler(req, body as Body)
  },
})

export const tooMany = () =>
  Response.json({ errors: [{ message: TOO_MANY }] }, { status: 429, headers: { 'Retry-After': '3600' } })

// A public form: limit, checks (which throw), trap field, then the real work after the answer.
// `website` is the trap: hidden on the page, so only a bot fills it, and it is told all went well.
const publicForm = (path: string, check: (req: PayloadRequest, body: Body) => () => Promise<unknown>) =>
  post(path, async (req, body) => {
    if (await overLimit(req, path)) return tooMany()
    const work = check(req, body)
    if (await overLimit(req, 'emails', { max: 10 })) return tooMany() // over all public forms together, and only for a form that is right
    if (!body.website) later(req.payload, work)
    return Response.json(SENT)
  })

const tooManyTo = (req: PayloadRequest, what: 'confirm' | 'reset' | 'staffReset', email: string) => overLimit(req, `email ${what}`, { max: 5, who: email })

const findByEmail = (payload: Payload, email: string) =>
  payload.db.findOne<Account>({ collection: 'accounts', where: { email: { equals: email } } })

const sendConfirmation = async (payload: Payload, account: Account) => {
  if (account._verificationToken) await mail(payload, 'confirm', { id: account.id })
}

const signUp = publicForm('/sign-up', (req, body) => {
  const { payload } = req
  const email = cleanEmail(body.email)
  invalid({
    name: nameError(body.name),
    email: emailError(email, req),
    dateOfBirth: birthDateError(body.dateOfBirth),
    password: passwordError(body.password),
    privacyNotice: body.privacyNotice === true ? null : 'Please confirm that you have read the privacy notice.',
  })
  const now = new Date().toISOString()
  const consent = body.marketingConsent === true
  const data = {
    kind: 'student' as const,
    name: (body.name as string).trim(),
    email,
    dateOfBirth: `${body.dateOfBirth}T00:00:00.000Z`,
    password: body.password as string,
    marketingConsent: consent,
    marketingConsentAt: consent ? now : null,
    lastSigninAt: now,
  }
  return async () => {
    const existing = await findByEmail(payload, email)
    // At most 5 an hour to one address. Over that the newest sign-up still counts, but no email goes out: the link already there works with the newest password.
    const quiet = await tooManyTo(req, 'confirm', email)
    if (!existing) {
      await payload.create({ collection: 'accounts', data, overrideAccess: true, disableVerificationEmail: true })
      const made = await findByEmail(payload, email)
      return made && !quiet && sendConfirmation(payload, made)
    }
    if (existing._verified) return quiet || mail(payload, 'alreadyRegistered', { id: existing.id })
    // Nobody has proved this address is theirs yet, so the newest sign-up wins and older links stop working.
    // Keeping the first would let a stranger sign up with your address and have you confirm their password.
    const token = (quiet && existing._verificationToken) || randomBytes(20).toString('hex')
    // `_verified` is in both places so that a confirmation at this very moment can never end up with this password.
    const { docs } = await payload.update({
      collection: 'accounts',
      where: { id: { equals: existing.id }, _verified: { not_equals: true } },
      data: { ...data, createdAt: now, _verified: false, _verificationToken: token },
      overrideAccess: true,
    })
    if (!docs.length || quiet) return
    return mail(payload, 'confirm', { id: existing.id })
  }
})

const resendConfirmation = publicForm('/resend-confirmation', (req, body) => {
  const email = cleanEmail(body.email)
  invalid({ email: emailError(email, req) })
  return async () => {
    const account = await findByEmail(req.payload, email)
    if (account && !account._verified && !(await tooManyTo(req, 'confirm', email))) await sendConfirmation(req.payload, account)
  }
})

// At most one reset email per person per 15 seconds. Written before Payload's transaction starts, never inside it: there it
// would need a second connection.
const mayReset = async (payload: Payload, table: 'users' | 'accounts', email: string): Promise<boolean> => {
  const { rowCount } = await payload.db.drizzle.execute(sql`
    UPDATE ${sql.identifier(table)} SET reset_password_requested_at = now()
    WHERE email = ${email} AND (reset_password_requested_at IS NULL OR reset_password_requested_at <= now() - interval '15 seconds')`)
  return !!rowCount
}

// Same path as Payload's own route, which has no limit; the first match wins.
const forgotPassword = publicForm('/forgot-password', (req, body) => {
  const email = cleanEmail(body.email)
  invalid({ email: emailError(email, req) })
  return async () => {
    const account = await findByEmail(req.payload, email)
    if (!account) return
    if (!account._verified) return (await tooManyTo(req, 'confirm', email)) ? undefined : sendConfirmation(req.payload, account) // a new password would not let them in yet
    if (!(await mayReset(req.payload, 'accounts', email)) || (await tooManyTo(req, 'reset', email))) return
    const token = await req.payload.forgotPassword({ collection: 'accounts', data: { email }, overrideAccess: true, disableEmail: true })
    if (token) await mail(req.payload, 'resetPassword', { id: account.id })
  }
})

// The same for staff. Not `post()`: the admin screen sends a form, with the fields as JSON in `_payload`.
export const staffForgotPassword: Endpoint = {
  path: '/forgot-password',
  method: 'post',
  handler: async (req) => {
    if (await overLimit(req, '/users/forgot-password')) return tooMany()
    const isForm = req.headers.get('content-type')?.startsWith('multipart/form-data')
    const read = async (): Promise<unknown> => (isForm ? JSON.parse(String((await req.formData?.())?.get('_payload'))) : req.json?.())
    const body = (await read().catch(() => null)) as Body | null
    const email = cleanEmail(body?.email)
    invalid({ email: emailError(email, req) })
    if (await overLimit(req, 'emails', { max: 10 })) return tooMany()
    later(req.payload, async () => {
      if (!(await mayReset(req.payload, 'users', email)) || (await tooManyTo(req, 'staffReset', email))) return
      const token = await req.payload.forgotPassword({ collection: 'users', data: { email }, disableEmail: true })
      const { rows } = await req.payload.db.drizzle.execute<{ id: string }>(sql`SELECT id FROM users WHERE email = ${email}`)
      if (token && rows[0]) await mail(req.payload, 'staffReset', { id: rows[0].id })
    })
    return Response.json(SENT)
  },
}

export const PAGE_HEADER = 'x-iec-student'

// The page says which student it was made for (`call` in account/_lib/Form.tsx). It only ever refuses: the session
// chooses the account. Missing is allowed (the API used directly has no page; so has our own server code).
export const refuseOtherPage = (req: PayloadRequest) => {
  const page = req.headers?.get(PAGE_HEADER)
  const id = accountId(req.user)
  if (page != null && id && page !== String(id)) throw new APIError(OTHER_PAGE, 403)
}

export const signedIn = (req: PayloadRequest): Account => {
  if (!accountId(req.user)) throw new UnauthorizedError(req.t)
  refuseOtherPage(req)
  return req.user as unknown as Account
}

export const signedInStudent = (req: PayloadRequest): Account => {
  const account = signedIn(req)
  if (account.kind !== 'student') throw new APIError('This is for student accounts.', 403)
  return account
}

const checkPassword = async (payload: Payload, { id }: Account, password: unknown): Promise<string> => {
  const hash = await checkPresent(payload, 'accounts', id, password)
  if (!hash) throw new ValidationError({ collection: 'accounts', errors: [{ path: 'currentPassword', message: 'The current password is not right.' }] })
  return hash
}
const changedMeanwhile = () => new APIError('Your account was changed just now. Sign in again and retry.', 409)

// The link proves the address, the password proves it is the same person who signed up (D-188). Without it, a stranger
// who signs up with your address after you did has you confirm their password.
const confirm = post('/confirm', async ({ payload }, body) => {
  const badLink = new APIError('This link does not work any more. If you confirmed your address before, just sign in. If not, use the newest email, or sign up again.', 400)
  const token = typeof body.token === 'string' ? body.token : ''
  if (!token) throw badLink
  const account = await payload.db.findOne<Account>({ collection: 'accounts', where: { _verificationToken: { equals: token } } })
  if (!account || account._verified) throw badLink
  if (!(await checkPresent(payload, 'accounts', account.id, body.password))) {
    invalid({ password: `This is not the password from the newest sign-up. After ${MAX_TRIES} wrong tries, wait 10 minutes. If you forgot it, sign up again.` })
  }
  // A sign-up since the check above has changed the token with the password, so this then finds nothing.
  const { rowCount } = await payload.db.drizzle.execute(sql`
    UPDATE accounts SET _verified = true, _verificationtoken = NULL, login_attempts = 0, lock_until = NULL, updated_at = now()
    WHERE id = ${account.id} AND _verificationtoken = ${token} AND hash = ${account.hash} AND _verified IS NOT TRUE`)
  if (!rowCount) throw badLink
  return Response.json({ message: 'Your email address is confirmed. You can sign in now.' })
})

const NO_PENDING_EMAIL = { pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpiresAt: null }

const changePassword = post('/change-password', async (req, body) => {
  const account = signedIn(req)
  invalid({ newPassword: passwordError(body.newPassword) })
  const hash = await checkPassword(req.payload, account, body.currentPassword)
  // Passing `req` keeps this session; Payload ends all the others.
  const { docs } = await req.payload.update({
    collection: 'accounts',
    where: { id: { equals: account.id }, hash: { equals: hash } },
    data: { password: body.newPassword as string, resetPasswordToken: null, ...NO_PENDING_EMAIL },
    req,
    overrideAccess: true,
  })
  if (!docs.length) throw changedMeanwhile()
  return Response.json({ message: 'Your password was changed.' })
})

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')

const changeEmail = post('/change-email', async (req, body) => {
  const { payload } = req
  const account = signedIn(req)
  const email = cleanEmail(body.email)
  invalid({ email: emailError(email, req) ?? (email === account.email ? 'This is already your email address.' : null) })
  const hash = await checkPassword(payload, account, body.currentPassword)
  if (await overLimit(req, '/change-email', { who: account.id, max: 5 })) return tooMany() // each sends two emails; a wrong password sends none
  const until = new Date(Date.now() + 3_600_000)
  const { rowCount } = await payload.db.drizzle.execute(sql`
    UPDATE accounts SET pending_email = ${email}, pending_email_token_hash = ${hashToken(newAddressToken(payload, String(account.id), email, until))},
      pending_email_expires_at = ${until.toISOString()}, updated_at = now()
    WHERE id = ${account.id} AND hash = ${hash}`)
  if (!rowCount) throw changedMeanwhile()
  later(payload, async () => {
    await mail(payload, 'emailChangeAsked', { id: account.id })
    await mail(payload, 'newAddress', { id: account.id })
  })
  return Response.json(SENT)
})

// No sign-in needed: the link may be opened on another device. The token proves the new address, the password that it is
// the person who asked: a mistyped address would otherwise hand the account to whoever reads that mailbox.
const confirmEmailChange = post('/confirm-email-change', async ({ payload }, body) => {
  const hash = hashToken(typeof body.token === 'string' ? body.token : '')
  const badLink = new APIError('This link does not work any more. Please ask for a new one.', 400)
  const account = await payload.db.findOne<Account>({
    collection: 'accounts',
    where: { pendingEmailTokenHash: { equals: hash }, pendingEmailExpiresAt: { greater_than: new Date().toISOString() } },
  })
  if (!account) throw badLink
  if (!(await checkPresent(payload, 'accounts', account.id, body.password))) {
    invalid({ password: `This is not the password of the account that asked for this change. After ${MAX_TRIES} wrong tries, wait 10 minutes.` })
  }
  // The old address hears of it first: while that email still waits, the change waits too.
  const { rowCount: untold } = await payload.db.drizzle.execute(sql`
    SELECT 1 FROM payload_jobs WHERE task_slug::text = 'send-email' AND input -> 'kept' ->> 'kind' = 'emailChangeAsked' AND input -> 'kept' -> 'ids' ->> 'id' = ${account.id}
      AND completed_at IS NULL AND has_error IS NOT TRUE LIMIT 1`)
  if (untold) throw new APIError('We first have to tell your old address, and the email service does not answer. Your address is not changed yet. Try this link again in a few minutes.', 409)
  let moved: { name: string; old_email: string } | undefined
  try {
    moved = await payload.db.drizzle.transaction(async (tx) => {
      // The lock makes a link work once even when used twice at the same moment. The same password hash as was checked:
      // a password reset since then stops the move.
      const { rows } = await tx.execute<{ name: string; old_email: string; new_email: string }>(sql`
        SELECT name, email AS old_email, pending_email AS new_email FROM accounts
        WHERE id = ${account.id} AND hash = ${account.hash} AND pending_email_token_hash = ${hash} AND pending_email_expires_at > now() FOR UPDATE`)
      if (!rows[0]) return
      // A sign-up nobody confirmed goes, as when a company invite is accepted: the link proves the address.
      await tx.execute(sql`
        WITH gone AS (DELETE FROM accounts WHERE email = ${rows[0].new_email} AND _verified IS NOT TRUE RETURNING id)
        DELETE FROM signin_log WHERE account_id IN (SELECT id FROM gone)`)
      // Reset links sent to the old address stop working too.
      await tx.execute(sql`
        UPDATE accounts SET email = pending_email, pending_email = NULL, pending_email_token_hash = NULL,
          pending_email_expires_at = NULL, reset_password_token = NULL, updated_at = now()
        WHERE id = ${account.id}`)
      return rows[0]
    })
  } catch (err) {
    // 23505: someone else took the address in the meantime. Only a confirmed account ends the link.
    const code = (err as { code?: string; cause?: { code?: string } }).code ?? (err as { cause?: { code?: string } }).cause?.code
    if (code !== '23505') throw new APIError('Something went wrong.', 500)
    await payload.db.drizzle.execute(sql`
      UPDATE accounts SET pending_email = NULL, pending_email_token_hash = NULL, pending_email_expires_at = NULL
      WHERE pending_email_token_hash = ${hash} AND EXISTS (SELECT 1 FROM accounts t WHERE t.email = accounts.pending_email AND t._verified)`)
  }
  if (!moved) throw badLink
  const { name, old_email: to } = moved
  later(payload, () => mailNow(payload, { to, ...emails.emailChanged(name) }))
  return Response.json({ message: 'Your email address was changed.' })
})

// Asks for the password, so an open laptop or a stolen session cannot do it. Students and company people (GDPR erasure):
// the last company admin is not refused (doc 07 7.1). Sales or Admin can invite a new one from the quote while it is
// kept: once nobody is in the company, the leads job treats it like any quote. Staff have no account here, so they get 401.
const deleteAccount = post('/delete', async (req, body) => {
  const { payload } = req
  const account = signedIn(req)
  const hash = await checkPassword(payload, account, body.currentPassword)
  if (!(await deletePerson(payload, account.id, { hash }))) throw changedMeanwhile()
  const email = account.kind === 'company' ? emails.companyAccountDeleted : emails.accountDeleted
  later(payload, () => mailNow(payload, { to: account.email, ...email(account.name) }))
  const cookie = generateExpiredPayloadCookie({
    collectionAuthConfig: payload.collections.accounts.config.auth,
    cookiePrefix: payload.config.cookiePrefix,
  })
  return Response.json({ message: 'Your account was deleted.' }, { headers: { 'Set-Cookie': cookie } })
})

// One file per call, made on the spot and kept nowhere (D-192). Students and company people, like deleting.
const exportData = post('/export', async (req, body) => {
  const { payload } = req
  const account = signedIn(req)
  const { format } = body
  if (format !== 'json' && format !== 'pdf') throw new APIError('Send the format: json or pdf.', 400)
  if (await overLimit(req, '/export', { who: account.id })) return tooMany()
  const data = await exportPerson(req, account, await checkPassword(payload, account, body.currentPassword))
  if (!data) throw changedMeanwhile()
  return fileAnswer(data, format, 'iec-my-data')
})

// Payload's own routes, closed.
const closed = (path: string): Endpoint => ({
  path,
  method: 'post',
  handler: () => Response.json({ errors: [{ message: 'Not found.' }] }, { status: 404 }),
})

export const accountEndpoints = [
  signUp,
  confirm,
  resendConfirmation,
  forgotPassword,
  changePassword,
  changeEmail,
  confirmEmailChange,
  deleteAccount,
  exportData,
  closed('/first-register'), // while the table is empty, anyone could make a confirmed account of any kind with it
  closed('/verify/:id'), // confirms without the password
]
