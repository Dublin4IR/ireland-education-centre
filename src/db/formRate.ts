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

// True when this visitor has used `form` more than `max` times this clock hour. Counts the call.
// Runs outside the request's transaction, so a rolled-back request still counts.
export const overLimit = async (
  { headers, payload }: Pick<PayloadRequest, 'headers' | 'payload'>,
  form: string,
  { max = 10, who = clientAddress(headers) }: { max?: number; who?: string } = {},
): Promise<boolean> => {
  if (who === 'unknown' && process.env.NODE_ENV === 'production') {
    payload.logger.error('form limit: no visitor address, so everyone shares one allowance (see RUNBOOK.md)')
  }
  const keyHash = createHmac('sha256', payload.secret).update(`form_rate:${form}:${who}`).digest('hex')
  const { rows } = await payload.db.drizzle.execute<{ count: number }>(sql`
    INSERT INTO form_rate (key_hash, hour, count) VALUES (${keyHash}, date_trunc('hour', now()), 1)
    ON CONFLICT (key_hash, hour) DO UPDATE SET count = form_rate.count + 1
    RETURNING count`)
  return rows[0].count > max
}
