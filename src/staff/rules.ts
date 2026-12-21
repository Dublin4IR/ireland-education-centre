import { sql } from '@payloadcms/db-postgres'
import {
  APIError,
  AuthenticationError,
  ValidationError,
  type CollectionBeforeChangeHook,
  type CollectionBeforeLoginHook,
  type CollectionBeforeOperationHook,
} from 'payload'
import { releaseSlots } from '../consultations/slots'
import { requireTx } from '../db/tables'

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
// other changes: all Admins could go at once (seen in a test).
export const onePersonAtATime: CollectionBeforeOperationHook = ({ args, operation }) => {
  const { data, id } = args as { data?: Record<string, unknown>; id?: string }
  if (operation === 'update' && !id && data && ['role', 'deactivatedAt', 'totpSecret'].some((field) => field in data)) {
    throw new APIError('Change role or access for one person at a time.', 400)
  }
  return args
}

type Row = { id: string; role: string; off: boolean; totp_secret: string | null }

// Role, deactivation and the 2-step secret change only here; the database trigger in
// src/db/staffGuard.ts refuses every other write to them.
export const guardStaffChange: CollectionBeforeChangeHook = async ({ data, originalDoc, operation, req }) => {
  if (operation === 'create') {
    data.deactivatedAt = null
    data.sessions = [] // Payload closes this field on update only: a create could bring its own login sessions
    // Only an Admin can add people, so a first person with any other role would lock everyone out.
    if (req.url && new URL(req.url, 'http://x').pathname.endsWith('/users/first-register')) data.role = 'admin'
    return data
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
  const secret = off ? null : (next.totpSecret ?? null)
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
    throw new APIError('This person was changed by someone else just now. Reload and try again.', 409)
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

// Runs after the password was accepted, on login and on password reset. Same answer as a wrong password.
export const refuseDeactivated: CollectionBeforeLoginHook = ({ req, user }) => {
  if (user.deactivatedAt) throw new AuthenticationError(req.t)
  return user
}
