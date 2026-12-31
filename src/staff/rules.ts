import { sql } from '@payloadcms/db-postgres'
import {
  APIError,
  AuthenticationError,
  initTransaction,
  killTransaction,
  ValidationError,
  type CollectionAfterChangeHook,
  type CollectionBeforeChangeHook,
  type CollectionBeforeLoginHook,
  type CollectionBeforeOperationHook,
  type PayloadRequest,
} from 'payload'
import { emails } from '../accounts/emails'
import { cleanEmail } from '../accounts/rules'
import { checkPresent, clearVisits, isPassword } from '../accounts/tries'
import { releaseSlots } from '../consultations/slots'
import { requireTx } from '../db/tables'
import { mail, mailNow } from '../email/mail'
import { HOW_DATE } from '../facts/dateFormat'
import { isDate } from '../facts/dates'
import { later } from '../later'
import { changed, iso } from '../saves/changed'
import { logStaffChange, type Action } from './resetTotp'

export const MIN_PASSWORD = 12

// Payload's own minimum is 3 and cannot be configured. Create, update (one or many), reset and
// first-user all pass here before they touch the password.
export const checkPasswordLength: CollectionBeforeOperationHook = ({ args, operation, req }) => {
  if (!['create', 'update', 'updateByID', 'resetPassword'].includes(operation)) return args
  const password = (args as { data?: { password?: unknown } }).data?.password
  if (password && (typeof password !== 'string' || password.trim().length < MIN_PASSWORD)) {
    const message = `Use a password of at least ${MIN_PASSWORD} characters.`
    throw new ValidationError({ collection: 'users', errors: [{ message, path: 'password' }] }, req.t)
  }
  return args
}

// Payload saves a bulk update in parallel inside one transaction, so the Admin count below would not see the
// other changes: all Admins could go at once (seen in a test). A password or an email is access too, and one person's.
export const onePersonAtATime: CollectionBeforeOperationHook = ({ args, operation }) => {
  const { data, id } = args as { data?: Record<string, unknown>; id?: string }
  if (operation === 'update' && !id && data && ['role', 'deactivatedAt', 'totpSecret', 'password', 'email'].some((field) => field in data)) {
    throw new APIError('Change role or access for one person at a time.', 400)
  }
  return args
}

// Or an Admin's open session could guess that Admin's password without end: 20 tries, unlock, 20 more.
export const refuseOwnUnlock: CollectionBeforeOperationHook = ({ args, operation, req }) => {
  if (operation !== 'unlock' || req.user?.collection !== 'users') return
  if (cleanEmail((args as { data?: { email?: unknown } }).data?.email) !== cleanEmail(req.user.email)) return
  throw new APIError('Ask another Admin to unlock your login, or wait 10 minutes.', 403)
}

// The message is also the label: the admin screen shows labels in its pop-up, and "Change Password" is closed after a refusal.
const refuse = (path: string, message: string, req: PayloadRequest) =>
  new ValidationError({ collection: 'users', errors: [{ label: message, message, path }] }, req.t)
const changedMeanwhile = () => new APIError('This person was changed by someone else just now. Reload and try again.', 409)

type Row = { id: string; role: string; off: boolean; totp_secret: string | null }

// A staff form sends what its page was opened with, as the text `[name, email, role, deactivatedAt]` (src/components/OpenedVersion.tsx).
// Not `updatedAt`: that also moves at every sign-in. Locks the same rows in the same order as `guardStaffChange`, so that two
// Admins who save each other never wait in a circle.
export const judgeStaff = async (req: PayloadRequest, id: string, opened: unknown) => {
  const { rows } = await (await requireTx(req)).execute<{ id: string; name: string; email: string; role: string; deactivated_at: string | null }>(sql`
    SELECT id, name, email, role, deactivated_at FROM users
    WHERE id = ${id} OR (role = 'admin' AND deactivated_at IS NULL)
    ORDER BY id FOR UPDATE`)
  const now = rows.find((r) => r.id === id.toLowerCase())
  if (now && opened !== JSON.stringify([now.name, now.email, now.role, iso(now.deactivated_at) ?? null])) throw changed()
}

// After the answer, so when the change is stored for good. A save can still be refused after this was asked for: then the row
// of the log, written in the same transaction, is not there.
const tellStaff = ({ payload }: PayloadRequest, { id, name, email }: { id: string; name: string; email: string }, did: Action[], log: string) =>
  later(payload, async () => {
    if (!(await payload.db.drizzle.execute(sql`SELECT 1 FROM totp_reset_log WHERE id = ${log}`)).rowCount) return
    const what = did.join(' ')
    await Promise.all([
      mail(payload, 'staffChanged', { id, what }),
      did.includes('email') && mailNow(payload, { to: email, ...emails.staffChanged(name, what) }), // the row holds the old address no more
    ])
  })

// Role, deactivation and the 2-step secret change only here; the database trigger in
// src/db/staffGuard.ts refuses every other write to them.
export const guardStaffChange: CollectionBeforeChangeHook = async ({ context, data, originalDoc, operation, req }) => {
  const { currentPassword } = data
  delete data.currentPassword // never stored, returned or logged
  const { openedStaff, resetsTotp } = context
  delete context.openedStaff // of this one save
  if (operation === 'create') {
    data.deactivatedAt = null
    data.sessions = [] // Payload closes this field on update only: a create could bring its own login sessions
    // Only an Admin can add people, so a first person with any other role would lock everyone out.
    if (req.url && new URL(req.url, 'http://x').pathname.endsWith('/users/first-register')) data.role = 'admin'
    return data
  }
  // Payload checks dates only after this, and by then any text would have switched the person off.
  if (data.deactivatedAt && !isDate(data.deactivatedAt)) throw refuse('deactivatedAt', HOW_DATE, req)

  const newPassword = !!data.password
  const newEmail = data.email !== undefined && cleanEmail(data.email) !== cleanEmail(originalDoc.email) // the admin form always sends it
  const staff = req.user?.collection === 'users' ? req.user : null // null: our own server code
  // For `finishStaffChange`. Set at every save, so that one that was refused leaves nothing to a later one in the same request.
  context.letIn = staff && staff.id !== originalDoc.id && newPassword ? { id: originalDoc.id, email: data.email ?? originalDoc.email } : null
  if (staff?.id === originalDoc.id && (newPassword || newEmail)) {
    // Payload opened its transaction before this and has only read in it. The try must stay counted when the save is refused,
    // and counting it beside an open transaction takes a second connection. So the transaction ends here and a new one starts.
    await killTransaction(req)
    const hash = await checkPresent(req.payload, 'users', originalDoc.id, currentPassword)
    if (!hash) throw refuse('currentPassword', 'Enter your current password. After 20 wrong tries wait 10 minutes.', req)
    if (hash !== originalDoc.hash) throw changedMeanwhile() // a later change is caught at the write (src/db/staleWrites.ts)
    await initTransaction(req)
    if (openedStaff !== undefined) await judgeStaff(req, originalDoc.id, openedStaff) // the lock of before is gone
  }

  const before = { role: originalDoc.role, off: originalDoc.deactivatedAt ?? null, secret: originalDoc.totpSecret ?? null }
  const next = { ...originalDoc, ...data }
  // The server sets the time; a later save keeps the first one.
  const off: string | null = next.deactivatedAt ? (before.off ?? new Date().toISOString()) : null
  if (off) {
    data.sessions = []
    data.totpSecret = null
    data.resetPasswordToken = null
  }
  data.deactivatedAt = off
  // Why they were away may be that somebody knows the old password.
  if (before.off && !off && (!newPassword || (await isPassword(req.payload, originalDoc, data.password)))) {
    throw refuse('password', 'To let this person back in press "Change Password" on this page and set a new one (not the present one) in the same save.', req)
  }
  const secret = off ? null : (next.totpSecret ?? null)
  if (staff && staff.id !== originalDoc.id) {
    // The login does not say that it is locked: after earlier wrong tries the new password would look wrong for 10 minutes.
    if (newPassword) Object.assign(data, { loginAttempts: 0, lockUntil: null })
    // `code`: a reset, or somebody switched off who had one.
    const did: Action[] = [...(resetsTotp || (off && before.secret) ? ['code' as const] : []), ...(newPassword ? ['password' as const] : []), ...(newEmail ? ['email' as const] : [])]
    const log = await logStaffChange(req, originalDoc.id, did)
    // Switching somebody off tells nobody. A new login for them does, or it could be taken over while they are off.
    if (log && (!off || newPassword || newEmail)) tellStaff(req, originalDoc as { id: string; name: string; email: string }, did, log)
  }
  if (next.role === before.role && off === before.off && secret === before.secret) return data

  const tx = await requireTx(req)
  // Locks this person and every active Admin, always in the same order. A parallel change waits here,
  // then Postgres checks the rows again, so an Admin who was just removed is not counted.
  const { rows } = (await tx.execute(sql`
    SELECT id, role, deactivated_at IS NOT NULL AS off, totp_secret FROM users
    WHERE id = ${originalDoc.id} OR (role = 'admin' AND deactivated_at IS NULL)
    ORDER BY id FOR UPDATE`)) as unknown as { rows: Row[] }
  const now = rows.find((r) => r.id === originalDoc.id)
  if (!now || now.role !== before.role || now.off !== !!before.off || (now.totp_secret ?? null) !== before.secret) {
    throw changedMeanwhile()
  }
  const wasAdmin = before.role === 'admin' && !before.off
  const staysAdmin = next.role === 'admin' && !off
  if (wasAdmin && !staysAdmin && rows.filter((r) => r.id !== now.id && r.role === 'admin' && !r.off).length < 2) {
    throw new APIError('At least two active Admins must remain.', 400)
  }
  if (off || !['admin', 'adviser'].includes(next.role)) await releaseSlots(tx, now.id)
  await tx.execute(sql`SELECT set_config('iec.staff_change', 'on', true)`)
  return data
}

// In the same transaction, once the row is written: a new person needs an id for the log, and see `clearVisits` for the other.
export const finishStaffChange: CollectionAfterChangeHook = async ({ context, doc, operation, req }) => {
  if (operation === 'create') {
    if (req.user) await logStaffChange(req, doc.id, ['created']) // not the first staff member, nor our own server code
    return
  }
  const letIn = context.letIn as Parameters<typeof clearVisits>[3] | null
  if (letIn) await clearVisits(await requireTx(req), req.payload, 'users', letIn)
}

// Runs after the password was accepted, on login and on password reset. Same answer as a wrong password.
export const refuseDeactivated: CollectionBeforeLoginHook = ({ req, user }) => {
  if (user.deactivatedAt) throw new AuthenticationError(req.t)
  return user
}
