import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import { APIError, type Payload } from 'payload'
import { emails } from '../accounts/emails'
import { quietly } from '../later'
import type { User } from '../payload-types'
import { irishTime } from './rules'

// Reads and writes of `consultation_slots` (doc 07 8.2); the endpoints are in endpoints.ts. Locks are always taken in the same order: the person first,
// then the slot.

export type Db = Pick<Payload['db']['drizzle'], 'execute'>
export const iso = (value: unknown) => new Date(value as string).toISOString()

// Sends nothing when the person has left in the meantime, and never throws.
export const tell = (payload: Payload, table: 'users' | 'accounts', id: string, email: (name: string) => { subject: string; html: string }) =>
  quietly(payload, async () => {
    const { rows } = await payload.db.drizzle.execute<{ name: string; email: string }>(sql`SELECT name, email FROM ${sql.identifier(table)} WHERE id = ${id}`)
    if (rows[0]) await payload.sendEmail({ to: rows[0].email, ...email(rows[0].name) })
  })
const who = { users: 'staff', accounts: 'student' } as const
export const tellTime = (payload: Payload, what: 'slotBooked' | 'bookingCancelled' | 'slotWithdrawn' | 'bookedForYou' | 'cancelledForYou', table: 'users' | 'accounts', id: string, startsAt: unknown) =>
  tell(payload, table, id, (name) => emails[what](name, irishTime(startsAt as string), who[table]))

// ---- Students ----

// The same answer for an unknown person, a company and an account that was never confirmed.
export const noStudent = () => new APIError('No confirmed student account was found.', 404)

// The one way to book, for the student and for staff. `staff`: the signed-in staff member who does it for them; it is
// recorded (D-208) and picks the words.
// `now`: the database's own clock, except in the tests of the 2-hour limit.
export const bookSlot = async (tx: Db, student: string, slot: string, now = sql`now()`, staff: string | null = null) => {
  const { rowCount } = await tx.execute(sql`
    SELECT 1 FROM accounts WHERE id = ${student} AND kind = 'student' AND _verified FOR UPDATE`) // two bookings at once wait here
  if (!rowCount) throw staff ? noStudent() : new APIError('Sign in again and retry.', 401)
  const other = await tx.execute(sql`
    SELECT 1 FROM consultation_slots WHERE booked_by_id = ${student} AND starts_at > ${now} AND cancelled_at IS NULL LIMIT 1`)
  if (other.rowCount) throw new APIError(`${staff ? 'This student already has' : 'You already have'} a consultation booked. Cancel it first to choose another time.`, 409)
  const { rows } = await tx.execute<{ adviser_id: string; starts_at: string }>(sql`
    UPDATE consultation_slots SET booked_by_id = ${student}, booked_by_staff_id = ${staff}, booked_at = now(), updated_at = now()
    WHERE id = ${slot} AND booked_by_id IS NULL AND cancelled_at IS NULL AND starts_at > ${now} + interval '2 hours'
    RETURNING adviser_id, starts_at`)
  if (!rows[0]) throw new APIError('This time was just taken, or starts in less than 2 hours. Please choose another.', 409)
  return rows[0]
}

export const cancelBooking = async (db: Db, student: string, slot: string, now = sql`now()`) =>
  (
    await db.execute<{ adviser_id: string; starts_at: string }>(sql`
      UPDATE consultation_slots SET booked_by_id = NULL, booked_by_staff_id = NULL, booked_at = NULL, updated_at = now()
      WHERE id = ${slot} AND booked_by_id = ${student} AND cancelled_at IS NULL AND starts_at > ${now}
      RETURNING adviser_id, starts_at`)
  ).rows[0] as { adviser_id: string; starts_at: string } | undefined

// Times only: no Meet link, no Adviser, and nothing about anyone who booked.
// ponytail: the 1,000 soonest; add a date range if Advisers ever open more than that.
export const freeSlots = async (db: Db) =>
  (
    await db.execute<{ id: string; starts_at: string; length: number }>(sql`
      SELECT id, starts_at, length_minutes::int AS length FROM consultation_slots
      WHERE booked_by_id IS NULL AND cancelled_at IS NULL AND starts_at > now() + interval '2 hours'
      ORDER BY starts_at, id LIMIT 1000`)
  ).rows.map((s) => ({ id: s.id, startsAt: iso(s.starts_at), lengthMinutes: s.length }))

// The student's own bookings until they end, so the link is still there during the meeting. At most two: one running
// and the next one.
export const ownBookings = async (db: Db, student: string) =>
  (
    await db.execute<{ id: string; starts_at: string; length: number; adviser: string | null; meet_link: string }>(sql`
      SELECT s.id, s.starts_at, s.length_minutes::int AS length, u.name AS adviser, s.meet_link
      FROM consultation_slots s LEFT JOIN users u ON u.id = s.adviser_id
      WHERE s.booked_by_id = ${student} AND s.cancelled_at IS NULL AND s.starts_at + s.length_minutes * interval '1 minute' > now()
      ORDER BY s.starts_at`)
  ).rows.map((s) => ({ id: s.id, startsAt: iso(s.starts_at), lengthMinutes: s.length, adviserName: s.adviser, meetLink: s.meet_link }))

// ---- Staff ----

// Locks an Adviser who may hold consultations. A switch-off locks the same row, so it cannot miss a slot made here.
export const lockAdviser = async (tx: Db, id: string) => {
  const { rowCount } = await tx.execute(sql`
    SELECT 1 FROM users WHERE id = ${id} AND deactivated_at IS NULL AND role IN ('admin', 'adviser') FOR UPDATE`)
  if (!rowCount) throw new APIError('Choose an active Adviser.', 400)
}
export const refuseOverlap = async (tx: Db, adviser: string, start: string, minutes: number, except: string | null = null) => {
  const { rowCount } = await tx.execute(sql`
    SELECT 1 FROM consultation_slots
    WHERE adviser_id = ${adviser} AND cancelled_at IS NULL AND starts_at > ${start}::timestamptz - interval '1 day' -- no slot is that long; this keeps the past unread
      AND (${except}::uuid IS NULL OR id <> ${except}::uuid)
      AND starts_at < ${start}::timestamptz + ${minutes}::int * interval '1 minute'
      AND starts_at + length_minutes * interval '1 minute' > ${start}::timestamptz
    LIMIT 1`)
  if (rowCount) throw new APIError('This overlaps a time that is already open.', 409)
}

// Someone who leaves or stops being an Adviser (doc 07 7.3). Runs in the transaction of that change, after it has
// locked the person. All future slots are locked first: a cancellation that is just being saved would otherwise be
// seen as booked by the delete and as free by the check, and stay behind.
export const releaseSlots = async (tx: Db, adviser: string) => {
  const future = sql`adviser_id = ${adviser} AND starts_at > now()`
  await tx.execute(sql`SELECT 1 FROM consultation_slots WHERE ${future} ORDER BY id FOR UPDATE`)
  await tx.execute(sql`DELETE FROM consultation_slots WHERE ${future} AND booked_by_id IS NULL`)
  const { rowCount } = await tx.execute(sql`SELECT 1 FROM consultation_slots WHERE ${future} AND cancelled_at IS NULL`)
  if (rowCount) {
    throw new APIError(`This person still has ${rowCount} booked ${rowCount === 1 ? 'consultation' : 'consultations'}. Find them under Consultations, then withdraw them or give them to another Adviser first.`, 400)
  }
}

// Step 2 of deletePerson. Future times are free again, and past ones forget which staff member booked them; the database
// blanks the student there. Returns whom to tell, after the commit: not for withdrawn ones, which were told already.
export const freeBookings = async (tx: Db, student: string) => {
  const { rows } = await tx.execute<{ adviser_id: string; starts_at: string; tell: boolean }>(sql`
    UPDATE consultation_slots SET booked_by_id = NULL, booked_by_staff_id = NULL, booked_at = NULL, updated_at = now()
    WHERE booked_by_id = ${student} AND (starts_at > now() OR booked_by_staff_id IS NOT NULL) RETURNING adviser_id, starts_at, starts_at > now() AND cancelled_at IS NULL AS tell`)
  return rows.filter((s) => s.tell)
}
export const tellFreed = (payload: Payload, freed: Awaited<ReturnType<typeof freeBookings>>) =>
  Promise.all(freed.map((s) => tellTime(payload, 'bookingCancelled', 'users', s.adviser_id, s.starts_at)))

// For the staff page: every Adviser sees every booking (D-129), and the Meet link of their own only; an Admin sees all.
// Call it only after isAdviser.
type Upcoming = { id: string; starts_at: string; started: boolean; bookable: boolean; student_id: string | null; adviser_id: string; adviser: string; student: string | null; student_email: string | null; booked_by_staff: string | null; meet_link: string | null }
const upcoming = async (db: Db, me: Pick<User, 'id' | 'role'>, which: SQL, limit: SQL) =>
  (
    await db.execute<Upcoming>(sql`
      SELECT s.id, s.starts_at, s.starts_at <= now() AS started, s.starts_at > now() + interval '2 hours' AS bookable, s.booked_by_id AS student_id, s.adviser_id, u.name AS adviser, a.name AS student, a.email AS student_email, b.name AS booked_by_staff,
        CASE WHEN s.adviser_id = ${me.id} OR ${me.role === 'admin'} THEN s.meet_link END AS meet_link
      FROM consultation_slots s LEFT JOIN users u ON u.id = s.adviser_id LEFT JOIN accounts a ON a.id = s.booked_by_id LEFT JOIN users b ON b.id = s.booked_by_staff_id
      WHERE s.cancelled_at IS NULL AND s.starts_at > now() - interval '1 day' AND s.starts_at + s.length_minutes * interval '1 minute' > now() AND ${which}
      ORDER BY s.starts_at ${limit}`)
  ).rows
// All of them, however many free times lie between: each student has one to come at most.
export const bookedSlots = (db: Db, me: Pick<User, 'id' | 'role'>) => upcoming(db, me, sql`s.booked_by_id IS NOT NULL`, sql``)
// A page of the free ones. One more is read: the next page starts with its moment, and this one stops before it. So no
// moment is cut in two, and the next page is never empty.
// ponytail: needs fewer than 200 free times at one moment, that is fewer than 200 Advisers.
const PAGE = 200
export const openSlots = async (db: Db, me: Pick<User, 'id' | 'role'>, from: string | null = null) => {
  const slots = await upcoming(db, me, sql`s.booked_by_id IS NULL AND s.starts_at >= coalesce(${from}::timestamptz, '-infinity')`, sql`LIMIT ${PAGE + 1}`)
  const later = slots[PAGE] ? iso(slots[PAGE].starts_at) : null
  return { slots: later ? slots.filter((s) => iso(s.starts_at) < later) : slots, later }
}
