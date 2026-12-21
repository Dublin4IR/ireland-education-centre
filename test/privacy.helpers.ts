import type { Payload } from 'payload'
import { newStaff } from './helpers'
import type { Browser } from './http'

// The staff privacy screen (src/leads/person.ts). Test files need the next/headers and next/server fakes in the file itself.
export const PERSON = '/leads/privacy/person'
export const REF = 'REQ-014'
export const ask = (who: Browser, action: string, email: string, more: object = {}) => who.send('POST', PERSON, { action, email, requestCameFromThisAddress: true, reference: REF, ...more })
export const find = async (who: Browser, email: string) => (await ask(who, 'find', email)).body
export const exported = async (who: Browser, email: string) => (await ask(who, 'export', email, { format: 'json' })).body
// What the screen sends back of the account it was shown.
export const shown = (account?: { id: string; emailConfirmed: boolean; createdAt: string } | null) => ({ account: account?.id, emailConfirmed: account?.emailConfirmed, createdAt: account?.createdAt })
// Find, then delete what was found, as the screen does.
export const erase = async (who: Browser, email: string) => ask(who, 'delete', email, { ...shown((await find(who, email)).account), typedAgain: email })

// A switched-off Admin whose session is still in the table: what the rule itself has to stop.
export const switchedOff = async (payload: Payload, enrolled: Browser) => {
  const admin = await newStaff(payload, 'admin')
  await enrolled.enrol(admin.email)
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    await c.query(`SET LOCAL iec.staff_change = 'on'`)
    await c.query('UPDATE users SET deactivated_at = now() WHERE id = $1', [admin.id])
    await c.query('COMMIT')
  } finally {
    c.release()
  }
  return admin.id
}
