import { sql } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'

// The one way to delete a person (doc 07 7.2). Applications, papers, messages, bookings, company members, quotes and
// sign-ups join it with their tables, in the order given there; test/security.deleteAccount.test.ts fails until they do.
// The row is locked first, so nothing new can be attached to it meanwhile. `hash`: only while this is still the stored
// password. Returns false when nothing was deleted.
export const deletePerson = (payload: Payload, id: string, { hash = null }: { hash?: string | null } = {}): Promise<boolean> =>
  payload.db.drizzle.transaction(async (tx) => {
    const { rowCount } = await tx.execute(sql`SELECT id FROM accounts WHERE id = ${id} AND (${hash}::varchar IS NULL OR hash = ${hash}) FOR UPDATE`)
    if (!rowCount) return false
    await tx.execute(sql`DELETE FROM saved_items WHERE account_id = ${id}`)
    await tx.execute(sql`DELETE FROM signin_log WHERE account_id = ${id}`)
    await tx.execute(sql`DELETE FROM accounts WHERE id = ${id}`) // its sessions go with it
    return true
  })
