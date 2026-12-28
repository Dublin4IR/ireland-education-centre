import { sql } from '@payloadcms/db-postgres'
import { APIError, AuthenticationError, commitTransaction, initTransaction, killTransaction, type CollectionSlug, type PayloadRequest } from 'payload'
import { seePastOwnLock } from '../accounts/tries'
import { requireTx } from './tables'

// Payload's login, refresh, logout, lock-out, reset and update read a whole login row and later write all of it
// back, so any of them could restore an old password hash, an old email or a session that had just been ended.
// Here, for every login collection, such a write becomes "what this request changed since its own read", applied
// under a row lock to the row as it is now.
// Relies on Payload 3.96.0 passing the same `req` to the read and the write; a write without its read is refused.
// Run test/security.stale.test.ts after every Payload upgrade (payloadcms/payload#17596 is about the same writes).

type Session = { id: string; expiresAt: Date | string }
export type Row = Record<string, unknown> & { sessions?: Session[] | null }

// If one of these changed after the read, the request may still end or extend a session, and nothing else.
const IDENTITY = ['hash', 'salt', 'email', '_verified', 'role', 'deactivatedAt', 'totpSecret']
// Other ways into the account. A new password or email closes them, also when they were opened after the read.
const OTHER_WAYS_IN = ['resetPasswordToken', 'pendingEmail', 'pendingEmailTokenHash', 'pendingEmailExpiresAt']

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const find = (sessions: Session[], { id }: Session) => sessions.find((s) => s.id === id)

// `read`: the row as this request read it. `wanted`: the row it wants to write. `now`: the row under the lock.
export const mergeWrite = (read: Row, wanted: Row, now: Row) => {
  const skip = ['id', 'sessions', 'updatedAt']
  const columns = Object.fromEntries(Object.entries(wanted).filter(([key, value]) => !skip.includes(key) && !same(value, read[key])))
  const newPassword = 'hash' in columns
  if (newPassword || 'email' in columns) for (const key of OTHER_WAYS_IN) if (key in wanted) columns[key] = null

  const [before, list, current] = [read.sessions ?? [], wanted.sessions ?? [], now.sessions ?? []]
  const added = list.filter((s) => !find(before, s))
  const extended = list.filter((s) => find(before, s) && !same(find(before, s)!.expiresAt, s.expiresAt))
  // Sessions opened after the read stay, unless this request signs everybody else out. An empty list counts as that:
  // a logout from the only known session looks the same as a logout from all, so the safe one of the two is taken.
  const signOutOthers = newPassword || !list.length
  const kept = current.filter((s) => find(list, s) || (!signOutOthers && !find(before, s)))
  const sessions = [...kept.map((s) => find(extended, s) ?? s), ...added]

  const changed = IDENTITY.some((key) => !same(read[key], now[key]))
  return {
    columns,
    sessions: same(sessions, current) ? undefined : sessions,
    lateSignIn: (changed && added.length > 0) || extended.some((s) => !find(current, s)),
    lateEdit: changed && Object.keys(columns).length > 0,
  }
}

type Adapter = ReturnType<typeof import('@payloadcms/db-postgres').postgresAdapter>

export const guardStaleWrites = (adapter: Adapter): Adapter => ({
  ...adapter,
  init: (args) => {
    const db = adapter.init(args)
    const original = { find: db.find, findOne: db.findOne, updateOne: db.updateOne }
    const isLogin = (slug: string) => Boolean(db.payload.collections[slug as CollectionSlug]?.config.auth?.useSessions)

    const reads = new WeakMap<object, Map<unknown, Row>>()
    const remember = (req: object | undefined, row: Row) => {
      if (!req) return
      if (!reads.has(req)) reads.set(req, new Map())
      reads.get(req)!.set(row.id, structuredClone(row)) // a copy: Payload changes `sessions` in place
    }

    db.findOne = async (query) => {
      const row = await original.findOne.call(db, query)
      if (row && isLogin(query.collection)) seePastOwnLock(query.req, row as Row)
      if (row && !query.select && isLogin(query.collection)) remember(query.req, row)
      return row as never
    }
    db.find = async (query) => {
      const result = await original.find.call(db, query)
      if (!query.select && isLogin(query.collection)) for (const row of result.docs) remember(query.req, row as Row)
      return result as never
    }

    db.updateOne = async (write) => {
      const { collection, id } = write
      const wanted = write.data as Row
      // Payload counting a wrong password, which `countTry` has done already. The answer keeps it from setting its own lock.
      if (isLogin(collection) && wanted.loginAttempts && typeof wanted.loginAttempts === 'object') return { loginAttempts: 1, lockUntil: null } as never
      // Writes of a few named columns are safe as they are.
      if (!id || !('sessions' in wanted) || !isLogin(collection)) return original.updateOne.call(db, write)
      const read = write.req && reads.get(write.req)?.get(String(id).toLowerCase()) // a uuid from a URL may be in capitals
      if (write.req && !read) throw new Error(`${collection}: a whole row was written that this request never read`)

      const req = (write.req ?? { payload: db.payload }) as PayloadRequest
      const ownTransaction = await initTransaction(req)
      try {
        const tx = await requireTx(req)
        await tx.execute(sql`SELECT 1 FROM ${sql.identifier(collection)} WHERE id = ${id} FOR UPDATE`)
        const row = () => original.findOne.call(db, { collection, req, where: { id: { equals: id } } }) as Promise<Row | null>
        const now = await row()
        if (!now) throw new APIError('Not found.', 404)

        // Without a `req` it is Payload's lock-out ending sessions (`countTry` keeps it from running now). What it read is not
        // known, so it can only end sessions.
        const { columns, sessions, lateSignIn, lateEdit } = read
          ? mergeWrite(read, wanted, now)
          : mergeWrite({ ...wanted, sessions: now.sessions }, { ...wanted, sessions: wanted.sessions?.filter((s) => find(now.sessions ?? [], s)) }, now)
        // The answer to a wrong password, so a late sign-in tells nothing.
        if (lateSignIn || (!read && IDENTITY.some((key) => !same(wanted[key], now[key])))) throw new AuthenticationError(req.t)
        if (lateEdit) throw new APIError('This person was changed by someone else just now. Reload and try again.', 409)

        // Two writes: Payload cannot write some columns and a list together without the whole row.
        const part = { collection, id, req, returning: false }
        if (wanted.updatedAt || Object.keys(columns).length) {
          await original.updateOne.call(db, { ...part, data: { ...columns, updatedAt: wanted.updatedAt } })
        }
        if (sessions) await original.updateOne.call(db, { ...part, data: { sessions, updatedAt: null } })

        const result = write.returning === false ? null : await row()
        remember(write.req, result ?? { ...read, ...wanted })
        if (ownTransaction) await commitTransaction(req)
        return result as never
      } catch (error) {
        if (ownTransaction) await killTransaction(req)
        throw error
      }
    }
    return db
  },
})
