import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { integer, pgTable, primaryKey, timestamp, varchar } from '@payloadcms/db-postgres/drizzle/pg-core'
import { createHmac } from 'node:crypto'
import { isIP, isIPv6 } from 'node:net'
import type { PayloadRequest } from 'payload'

// Doc 07 4.7: hits per form, per address, per hour. Holds a keyed hash, never the address. Cleared daily.
const formRate = pgTable(
  'form_rate',
  {
    key_hash: varchar('key_hash').notNull(),
    hour: timestamp('hour', { withTimezone: true, precision: 3 }).notNull(),
    count: integer('count').notNull(),
  },
  (t) => [primaryKey({ columns: [t.key_hash, t.hour] })],
)

export const addFormRate: PostgresAdapter['afterSchemaInit'][number] = ({ schema }) => ({
  ...schema,
  tables: { ...schema.tables, form_rate: formRate },
})

// One IPv6 customer holds a whole /64, so the limit counts that, not the single address.
const network = (ip: string): string => {
  if (!isIPv6(ip) || /^::ffff:/i.test(ip)) return ip
  const [head, tail] = ip.split('::').map((part) => part.split(':').filter(Boolean))
  const groups = tail ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')
}

// Only Vercel's own header is trusted, and only on Vercel: anywhere else the visitor can send it.
// Vercel documents that it overwrites x-forwarded-for, and that this header is the same value but safe from a proxy
// on top (vercel.com/docs/headers/request-headers). Check with a forged header on the first deployment (RUNBOOK.md).
// Without it everyone shares one allowance: the limit gets stricter, never looser.
export const clientAddress = (headers: Headers): string => {
  const ip = process.env.VERCEL ? (headers.get('x-vercel-forwarded-for')?.split(',')[0].trim() ?? '') : ''
  return isIP(ip) ? network(ip) : 'unknown'
}

const checkAddress = (payload: PayloadRequest['payload'], who: string) => {
  if (who === 'unknown' && process.env.NODE_ENV === 'production') {
    payload.logger.error('form limit: no visitor address, so everyone shares one allowance (see RUNBOOK.md)')
  }
}
const keyOf = (payload: PayloadRequest['payload'], form: string, who: string) =>
  createHmac('sha256', payload.secret).update(`form_rate:${form}:${who}`).digest('hex')
// The key of one login from one address: half names the login, half the address with it. So the primary key finds all of a login.
const halfOf = (payload: PayloadRequest['payload'], login: string) => keyOf(payload, 'login', login).slice(0, 32)

// True when this visitor has used `form` more than `max` times this clock hour. Counts the call.
// Runs outside the request's transaction, so a rolled-back request still counts. With `db`, a transaction, it does not.
export const overLimit = async (
  { headers, payload }: Pick<PayloadRequest, 'headers' | 'payload'>,
  form: string,
  { max = 10, who = clientAddress(headers), db = payload.db.drizzle }: { max?: number; who?: string; db?: Pick<typeof payload.db.drizzle, 'execute'> } = {},
): Promise<boolean> => {
  checkAddress(payload, who)
  const keyHash = keyOf(payload, form, who)
  const { rows } = await db.execute<{ count: number }>(sql`
    INSERT INTO form_rate (key_hash, hour, count) VALUES (${keyHash}, date_trunc('hour', now()), 1)
    ON CONFLICT (key_hash, hour) DO UPDATE SET count = form_rate.count + 1
    RETURNING count`)
  return rows[0].count > max
}

export const TOO_MANY = 'Too many tries. Please wait an hour and try again.'
const ONE_LOGIN = 10
const ALL_LOGINS = 50
type Db = Pick<PayloadRequest['payload']['db']['drizzle'], 'execute'>

// Counts a sign-in of this visitor before the password is checked: for this login (`login` names it) and in all. Null when
// one of the two is used up; that writes nothing. Otherwise what gives the try back, for a right password.
// Always the login first, then the total, so that two at once cannot lock each other up.
// The 2-step code of a person counts like one more login, so codes and passwords share the total (src/staff/totpCodes.ts).
export const countSignIn = async ({ headers, payload }: Pick<PayloadRequest, 'headers' | 'payload'>, login: string): Promise<((tx: Db) => Promise<unknown>) | null> => {
  const who = clientAddress(headers)
  checkAddress(payload, who)
  const [one, all] = [halfOf(payload, login) + keyOf(payload, 'sign-in to one', `${who} ${login}`).slice(32), keyOf(payload, 'sign-in', who)]
  const { rows } = await payload.db.drizzle.execute<{ hour: string }>(sql`
    WITH one AS (
      INSERT INTO form_rate (key_hash, hour, count) SELECT ${one}, date_trunc('hour', now()), 1
      WHERE NOT EXISTS (SELECT 1 FROM form_rate WHERE key_hash = ${all} AND hour = date_trunc('hour', now()) AND count >= ${ALL_LOGINS})
      ON CONFLICT (key_hash, hour) DO UPDATE SET count = form_rate.count + 1 WHERE form_rate.count < ${ONE_LOGIN}
      RETURNING hour
    ), total AS (
      INSERT INTO form_rate (key_hash, hour, count) SELECT ${all}, hour, 1 FROM one
      ON CONFLICT (key_hash, hour) DO UPDATE SET count = form_rate.count + 1 WHERE form_rate.count < ${ALL_LOGINS}
      RETURNING hour
    )
    SELECT hour::text FROM total`)
  if (!rows[0]) return null
  // By the hour it was counted in: the clock may have moved on.
  return (tx) => tx.execute(sql`
    WITH one AS (UPDATE form_rate SET count = count - 1 WHERE key_hash = ${one} AND hour = ${rows[0].hour}::timestamptz RETURNING hour)
    UPDATE form_rate SET count = count - 1 WHERE key_hash = ${all} AND hour = (SELECT hour FROM one)`)
}

// The used up tries of these logins are over, from every address. The total of each address stays. ('g' comes after every hex digit.)
export const clearSignIns = (db: Db, payload: PayloadRequest['payload'], logins: string[]) =>
  db.execute(sql`DELETE FROM form_rate WHERE ${sql.join(logins.map((login) => halfOf(payload, login)).map((half) => sql`(key_hash >= ${half} AND key_hash < ${half + 'g'})`), sql` OR `)}`)

// 2-step codes that were used, each for one person. Not by the current hour, because a code still works after the turn of one:
// all have the same endless `hour`, so the primary key lets exactly one request in, and the daily clean-up leaves them alone.
// `count` is the minute of use. The add-on takes a code for about 90 seconds; the next one used clears those older than 10 minutes.
// The hash after USED starts with a letter that no other key has (those are hex), so the index finds them together.
const USED = 'totp '
const usedKey = (payload: PayloadRequest['payload'], person: string, code: string) => USED + keyOf(payload, 'used 2-step code', `${person} ${code}`)

export const codeWasUsed = async (payload: PayloadRequest['payload'], person: string, code: string): Promise<boolean> =>
  !!(await payload.db.drizzle.execute(sql`SELECT 1 FROM form_rate WHERE key_hash = ${usedKey(payload, person, code)} AND hour = 'infinity'`)).rowCount

// True for the one request that records it.
export const useCode = async (payload: PayloadRequest['payload'], person: string, code: string): Promise<boolean> =>
  !!(await payload.db.drizzle.execute(sql`
    WITH minute AS (SELECT floor(extract(epoch FROM now()) / 60)::int AS now), old AS (
      DELETE FROM form_rate WHERE key_hash >= ${USED} AND hour = 'infinity' AND count < (SELECT now FROM minute) - 10
    )
    INSERT INTO form_rate (key_hash, hour, count) SELECT ${usedKey(payload, person, code)}, 'infinity', now FROM minute
    ON CONFLICT DO NOTHING RETURNING 1`)).rowCount
