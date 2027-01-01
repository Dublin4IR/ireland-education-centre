import { drizzle } from '@payloadcms/db-postgres/drizzle/node-postgres'
import { PgDialect } from '@payloadcms/db-postgres/drizzle/pg-core'
import { sql, type SQL } from '@payloadcms/db-postgres/drizzle'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { bookedSlots, bookSlot, cancelBooking, freeBookings, freeSlots, giveSlot, openSlots, refuseOverlap, refuseUsedLink, releaseSlots, studentTimes, type Db } from '../src/consultations/slots'
import { inbox, mark, thread, whomToTell } from '../src/messages/messages'
import { payloadInstance } from './helpers'

// Budgets in 8 kB pages for the real queries, on about five years of use (doc 07 section 10): 5,000 students,
// 150,000 messages and 50,000 slots, in temporary copies that hide the real tables.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

it('free slots, bookings, the inbox and a thread stay within their page budgets', async () => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    for (const t of ['users', 'accounts', 'messages', 'consultation_slots']) await c.query(`CREATE TEMP TABLE ${t} (LIKE public.${t} INCLUDING ALL) ON COMMIT DROP`)
    await c.query(`INSERT INTO users (name, role, email) SELECT 'p', 'adviser', 'perf-' || g || '@test.invalid' FROM generate_series(1, 5) g`)
    await c.query(`INSERT INTO accounts (kind, name, email, _verified) SELECT 'student', 'p', 'perf-' || g || '@test.invalid', true FROM generate_series(1, 5000) g`)
    // 30 messages each of 300 characters; 100 students wait for an answer, and half of IEC's were never opened.
    await c.query(`
      INSERT INTO messages (student_id, sender_account_id, body, created_at, read_at)
      SELECT a.id, CASE WHEN m % 2 = 0 THEN a.id END, repeat('x', 300), now() - (m * 5000 + a.n) * interval '15 minutes', CASE WHEN m % 4 <> 1 AND (m > 0 OR a.n > 100) THEN now() END
      FROM (SELECT id, row_number() OVER () AS n FROM accounts) a, generate_series(0, 29) m`)
    // One student with far more, so that reading a whole thread for one page shows. None of them in the last year.
    await c.query(`
      INSERT INTO messages (student_id, sender_account_id, body, created_at, read_at)
      SELECT a.id, CASE WHEN m % 2 = 0 THEN a.id END, repeat('x', 300), now() - interval '1 year' - m * interval '5 hours', now()
      FROM accounts a, generate_series(1, 3000) m WHERE a.email = 'perf-77@test.invalid'`)
    // Half of the past ones were never booked; 400 are to come, half of them free.
    await c.query(`
      INSERT INTO consultation_slots (adviser_id, starts_at, meet_link, booked_by_id)
      SELECT u.id, now() + (81 - g) * interval '1 hour', 'https://meet.google.com/abc-defg-hij', CASE WHEN g % 2 = 0 THEN (SELECT id FROM accounts WHERE email = 'perf-' || (1 + g % 5000) || '@test.invalid') END
      FROM users u, generate_series(1, 10000) g`)
    // One past time in ten was booked and cancelled.
    await c.query(`UPDATE consultation_slots SET cancelled_at = now(), booked_at = now(), booked_by_id = NULL WHERE starts_at < now() AND extract(epoch FROM starts_at)::bigint / 3600 % 10 = 0`)
    for (const t of ['users', 'accounts', 'messages', 'consultation_slots']) await c.query(`ANALYZE ${t}`)
    const id = async (text: string) => (await c.query(text)).rows[0].id as string
    const student = await id(`SELECT id FROM accounts WHERE email = 'perf-77@test.invalid'`)
    const unbooked = await id(`SELECT id FROM accounts WHERE email = 'perf-78@test.invalid'`)
    const adviser = await id(`SELECT id FROM users LIMIT 1`)
    const slot = await id(`SELECT id FROM consultation_slots WHERE booked_by_id IS NULL AND starts_at > now() + interval '1 day' LIMIT 1`)

    const forThem = await id(`SELECT id FROM accounts WHERE email = 'perf-80@test.invalid'`)
    const second = await id(`SELECT id FROM consultation_slots WHERE booked_by_id IS NULL AND id <> '${slot}' AND starts_at > now() + interval '1 day' LIMIT 1`)

    const slotAdviser = (await c.query(`SELECT adviser_id FROM consultation_slots WHERE id = $1`, [slot])).rows[0].adviser_id as string

    const newest = await id(`SELECT id FROM messages WHERE student_id = '${student}' ORDER BY created_at DESC LIMIT 1`)

    // Every statement a function sends is explained on the same rows first; its pages and rows are added up.
    const real = drizzle({ client: c }) as unknown as Db
    const measure = async (run: (db: Db) => Promise<unknown>) => {
      const sum = { pages: 0, rows: 0 }
      const execute = async (query: SQL) => {
        const { sql: text, params } = new PgDialect().sqlToQuery(query)
        await c.query('SAVEPOINT plan')
        const plan = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, params)).rows[0]['QUERY PLAN'][0].Plan
        await c.query('ROLLBACK TO plan') // the explained write did happen
        for (const key of ['Shared Hit Blocks', 'Shared Read Blocks', 'Local Hit Blocks', 'Local Read Blocks']) sum.pages += plan[key]
        sum.rows += plan['Actual Rows']
        return real.execute(query)
      }
      await run({ execute } as unknown as Db)
      return sum
    }
    const cases: [string, number, number, (db: Db) => Promise<unknown>][] = [
      // name, pages at most, rows at least
      ['the free slots', 50, 190, freeSlots],
      ['book one', 60, 2, (db) => bookSlot(db, unbooked, slot)],
      ['book one for a student', 62, 3, (db) => bookSlot(db, forThem, second, undefined, adviser)], // the staff member is locked too
      ['my bookings', 15, 1, (db) => studentTimes(db, student)],
      ['the booked times for staff', 200, 200, (db) => bookedSlots(db, { id: adviser, role: 'adviser' })],
      ['the free times for staff', 200, 190, (db) => openSlots(db, { id: adviser, role: 'adviser' })],
      ['the overlap check', 10, 0, (db) => refuseOverlap(db, adviser, '2035-01-01T10:00:00.000Z', 600)],
      ['the overlap check among open times', 25, 1, (db) => refuseOverlap(db, adviser, new Date(Date.now() + 40 * 3600_000).toISOString(), 30).catch(() => {})],
      ['the check of a Meet link', 1100, 0, (db) => refuseUsedLink(db, 'https://meet.google.com/new-link-xyz')], // reads every time once: no index, a few openings a day
      ['the inbox', 300, 500, (db) => inbox(db)],
      ['one thread', 60, 51, (db) => thread(db, student)],
      ['whom to email', 20, 5, (db) => whomToTell(db, student, newest)],
      ['mark as read, for staff', 60, 0, (db) => mark(db, newest, sql`m.sender_account_id IS NOT NULL`)],
      ['mark as read, for the student', 600, 0, (db) => mark(db, newest, sql`m.student_id = ${student} AND m.sender_account_id IS NULL`)], // reads the 3,000 of the longest thread
      ['free the bookings of a deleted student', 200, 1, (db) => freeBookings(db, student)],
      ['an Adviser leaves', 400, 120, (db) => releaseSlots(db, adviser).catch(() => {})], // refused, after the same reads
      ['give one to an Adviser with a new link', 1200, 2, (db) => giveSlot(db, slot, slotAdviser, 'https://meet.google.com/new-link-xyz')], // the check of the link, and little more
      ['cancel one', 40, 1, (db) => cancelBooking(db, unbooked, slot)], // the one booked above
    ]
    const measured: Record<string, { pages: number; rows: number }> = {}
    for (const [name, , , run] of cases) measured[name] = await measure(run)
    for (const [name, most, least] of cases) {
      expect(measured[name].rows, `${name}: ${JSON.stringify(measured)}`).toBeGreaterThanOrEqual(least)
      expect(measured[name].pages, `${name}: ${JSON.stringify(measured)}`).toBeLessThanOrEqual(most)
    }
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
})
