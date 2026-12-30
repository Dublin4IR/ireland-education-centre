import type { Payload } from 'payload'

// What the sign-in log screen reads (src/components/SignInLogView.tsx). Both logs are written elsewhere: `signin_log` by
// src/signInLog.ts, `totp_reset_log` by src/staff. A student or company person is never named here: only staff are.
export const SIGN_INS = 200
export const STAFF_CHANGES = 100
export const CHANGES: Record<string, string> = { code: '2-step login reset', password: 'New password set', email: 'Email address changed', created: 'Login made' }

export type SignInRow = { at: string; who: string; success: boolean }
export type StaffChangeRow = { at: string; whose: string; by: string; action: string }

// The newest by id, which has an index and follows the time. "Wrong only" walks back from the end until it has enough.
// ponytail: with hardly a wrong one it walks the whole log (perf.signInLog.test.ts); a partial index if the log outgrows that.
export const signInsSql = (wrongOnly: boolean) => `
  SELECT l.at, l.success, CASE
      WHEN l.user_id IS NOT NULL THEN coalesce(u.email, 'deleted')
      WHEN l.account_id IS NULL THEN 'unknown email address'
      WHEN a.id IS NULL THEN 'deleted'
      ELSE 'student or company account' END AS who
  FROM (SELECT * FROM signin_log ${wrongOnly ? 'WHERE NOT success' : ''} ORDER BY id DESC LIMIT ${SIGN_INS}) l
  LEFT JOIN users u ON u.id = l.user_id
  LEFT JOIN accounts a ON a.id = l.account_id
  ORDER BY l.at DESC, l.id DESC`

export const staffChangesSql = `
  SELECT l.at, l.action, coalesce(w.email, 'deleted') AS whose, coalesce(b.email, 'deleted') AS by
  FROM (SELECT * FROM totp_reset_log ORDER BY id DESC LIMIT ${STAFF_CHANGES}) l
  LEFT JOIN users w ON w.id = l.user_id
  LEFT JOIN users b ON b.id = l.reset_by
  ORDER BY l.at DESC, l.id DESC`

export const readSignIns = async (payload: Payload, wrongOnly: boolean) => (await payload.db.drizzle.execute<SignInRow>(signInsSql(wrongOnly))).rows
export const readStaffChanges = async (payload: Payload) => (await payload.db.drizzle.execute<StaffChangeRow>(staffChangesSql)).rows
