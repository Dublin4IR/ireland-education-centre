import { pbkdf2 } from 'node:crypto'
import { promisify } from 'node:util'
import {
  APIError,
  Forbidden,
  LockedAuth,
  UnverifiedEmail,
  ValidationError,
  type CollectionAfterLoginHook,
  type CollectionBeforeChangeHook,
  type CollectionBeforeOperationHook,
  type CollectionConfig,
  type FieldAccess,
} from 'payload'
import { adminOrOwnAccount, denyAll, ownAccount } from '../access'
import { emails } from '../accounts/emails'
import { accountEndpoints, PasswordIsRight, refuseOtherPage } from '../accounts/endpoints'
import { birthDateError, cleanEmail, nameError, passwordError } from '../accounts/rules'
import { signInLog } from '../signInLog'
import { siteUrl } from '../siteUrl'

const log = signInLog({ table: 'accounts', column: 'account_id' })

// Set only by hooks and server code (doc 07 4.10, "system").
const never: FieldAccess = () => false
const system = { create: never, update: never }

// These rules sit on the operation, not on a route, so REST, GraphQL and server code all pass through them.
const guard: CollectionBeforeOperationHook = async ({ args, operation, overrideAccess, req }) => {
  const data = (args as { data?: Record<string, unknown> }).data ?? {}

  if (operation === 'update' && !overrideAccess) refuseOtherPage(req) // PATCH /accounts/:id: the profile form

  if (operation === 'forgotPassword' && !overrideAccess) throw new Forbidden(req.t) // only our endpoint, which has the limit

  if (operation === 'update' && !overrideAccess && data.password !== undefined) {
    throw new APIError('Use change-password, which asks for the current password.', 403)
  }
  if (operation === 'create' || operation === 'resetPassword' || (operation === 'update' && data.password !== undefined)) {
    const message = passwordError(data.password)
    if (message) throw new ValidationError({ collection: 'accounts', errors: [{ message, path: 'password' }] })
  }

  // Payload answers at once for an unknown or locked email and hashes only for the rest. Hash here too, so the
  // time taken does not tell who has an account.
  if (operation === 'login') {
    const found = await req.payload.db.findOne<{ id: string; lockUntil?: string | null }>({
      collection: 'accounts',
      req,
      where: { email: { equals: cleanEmail(data.email) } },
    })
    if (!found || (found.lockUntil && new Date(found.lockUntil) > new Date())) {
      await promisify(pbkdf2)(String(data.password), 'no-account', req.payload.config.auth.passwordHashIterations, 32, 'sha256')
    }
  }
}

const stampConsent: CollectionBeforeChangeHook = ({ data, originalDoc }) => {
  if (Boolean(data.marketingConsent) !== Boolean(originalDoc?.marketingConsent)) {
    data.marketingConsentAt = data.marketingConsent ? new Date().toISOString() : null
  }
  return data
}

// `signin_log` is cleared after 12 months, so the unused-accounts job needs its own date (doc 07 4.4).
const recordSignIn: CollectionAfterLoginHook = async ({ req, user }) => {
  await req.payload.db.updateOne({
    collection: 'accounts',
    id: user.id,
    data: { lastSigninAt: new Date().toISOString(), dormantWarnedAt: null, dormantDeleteAfter: null },
    req,
    returning: false,
  })
}

// Student and company logins (doc 07 4.4). Never the admin panel, never deleted one by one (G12).
export const Accounts: CollectionConfig = {
  slug: 'accounts',
  auth: {
    maxLoginAttempts: 5,
    lockTime: 10 * 60 * 1000,
    removeTokenFromResponses: true, // the session lives in the HttpOnly cookie only
    cookies: { sameSite: 'Lax', secure: siteUrl.startsWith('https://') },
    verify: {
      generateEmailHTML: ({ token }) => emails.confirm(token).html,
      generateEmailSubject: () => emails.confirm('').subject,
    },
    forgotPassword: {
      expiration: 60 * 60 * 1000,
      generateEmailHTML: (args) => emails.resetPassword(args?.user?.name ?? '', args?.token ?? '').html,
      generateEmailSubject: () => emails.resetPassword('', '').subject,
    },
  },
  admin: { useAsTitle: 'email' },
  access: {
    create: denyAll, // people sign up through POST /api/accounts/sign-up
    read: adminOrOwnAccount,
    update: ownAccount,
    delete: denyAll,
    readVersions: denyAll,
    unlock: denyAll, // a lock ends by itself after 10 minutes
    admin: () => false,
  },
  endpoints: accountEndpoints,
  hooks: {
    beforeOperation: [guard, log.beforeOperation],
    beforeChange: [stampConsent],
    beforeLogin: [
      ({ context }) => {
        if (context.passwordCheckOnly) throw new PasswordIsRight()
      },
    ],
    afterLogin: [recordSignIn, log.afterLogin],
    afterOperation: [
      // A new password cancels a waiting email change: whoever asked for it may be why the password was reset.
      async ({ operation, req, result }) => {
        const id = operation === 'resetPassword' && (result as { user?: { id?: string } }).user?.id
        if (id) {
          await req.payload.db.updateOne({
            collection: 'accounts',
            id,
            data: { pendingEmail: null, pendingEmailTokenHash: null, pendingEmailExpiresAt: null },
            req,
            returning: false,
          })
        }
        return result
      },
    ],
    afterError: [
      // "Locked" says that the email has an account. So does "not confirmed": sign up with someone's address and your
      // own password, then sign in, and only an address with a confirmed account would say "wrong password".
      ({ error, req }) =>
        error instanceof LockedAuth || error instanceof UnverifiedEmail
          ? { response: { errors: [{ message: req.t('error:emailOrPasswordIncorrect') }] }, status: 401 }
          : undefined,
    ],
  },
  fields: [
    { name: 'kind', type: 'select', required: true, options: ['student', 'company'], access: system },
    { name: 'name', type: 'text', required: true, validate: (value: unknown) => nameError(value) ?? true },
    { name: 'email', type: 'email', required: true, access: system },
    { name: '_verified', type: 'checkbox', access: system },
    { name: '_verificationToken', type: 'text', index: true, hidden: true, access: { ...system, read: never } },
    {
      name: 'dateOfBirth',
      type: 'date',
      admin: { date: { pickerAppearance: 'dayOnly' } },
      access: { update: never },
      validate: (value: unknown, { data }: { data: unknown }) => {
        if (!value && (data as { kind?: string }).kind === 'company') return true
        return birthDateError(value ? new Date(value as string).toISOString().slice(0, 10) : value) ?? true
      },
    },
    { name: 'phone', type: 'text', maxLength: 40 },
    { name: 'country', type: 'text', maxLength: 100 },
    { name: 'levelWanted', type: 'select', options: ['bachelor', 'master', 'diploma', 'short', 'not_sure'] },
    { name: 'intakeWanted', type: 'text', maxLength: 50 },
    { name: 'marketingConsent', type: 'checkbox', required: true, defaultValue: false },
    { name: 'marketingConsentAt', type: 'date', access: system },
    { name: 'lastSigninAt', type: 'date', index: true, access: system },
    { name: 'dormantWarnedAt', type: 'date', access: system },
    { name: 'dormantDeleteAfter', type: 'date', access: system }, // the date in that warning email: a shorter period set later does not move it
    { name: 'pendingEmail', type: 'text', access: system },
    { name: 'pendingEmailTokenHash', type: 'text', index: true, hidden: true, access: { ...system, read: never } },
    { name: 'pendingEmailExpiresAt', type: 'date', access: system },
    // Payload's own column, named here because it lets a person PATCH it otherwise.
    { name: 'createdAt', type: 'date', index: true, access: system, admin: { disableBulkEdit: true, hidden: true } },
  ],
}
