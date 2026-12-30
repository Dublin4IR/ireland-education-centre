import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import { APIError, type Payload } from 'payload'
import { emails } from '../accounts/emails'
import { quietly } from '../later'
import type { User } from '../payload-types'
import { irishTime, meetRoom } from './rules'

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
export const tellTime = (payload: Payload, what: 'slotBooked' | 'bookingCancelled' | 'slotWithdrawn' | 'bookedForYou' | 'cancelledForYou' | 'consultationChanged', table: 'users' | 'accounts', id: string, startsAt: unknown) =>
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
  // They book again, so what IEC cancelled before is no news any more (`studentTimes`).
  // Waits for nobody: `releaseSlots` may hold such a row and wait for the time that is booked here.
  await tx.execute(sql`
    UPDATE consultation_slots SET updated_at = now() WHERE id IN (
      SELECT id FROM consultation_slots WHERE booked_by_id = ${student} AND cancelled_at IS NOT NULL AND starts_at > ${now} FOR UPDATE SKIP LOCKED)`)
  const { rows } = await tx.execute<{ adviser_id: string; starts_at: string }>(sql`
    UPDATE consultation_slots SET booked_by_id = ${student}, booked_by_staff_id = ${staff}, booked_at = now(), updated_at = now()
    WHERE id = ${slot} AND booked_by_id IS NULL AND cancelled_at IS NULL AND starts_at > ${now} + interval '2 hours'
    RETURNING adviser_id, starts_at`)
  if (!rows[0]) throw new APIError('This time was just taken, or starts in less than 2 hours. Please choose another.', 409)
  return rows[0]
}

// The time is withdrawn, not free again: the student has had its Meet link. `booked_at` stays as the sign of that, for
// `refuseUsedLink`. `byIec`: the student stays on the row, as when a time is withdrawn, so that they can be told.
export const cancelBooking = async (db: Db, student: string, slot: string, now = sql`now()`, byIec = false) =>
  (
    await db.execute<{ adviser_id: string; starts_at: string }>(sql`
      UPDATE consultation_slots SET ${byIec ? sql`` : sql`booked_by_id = NULL, booked_by_staff_id = NULL,`} cancelled_at = now(), updated_at = now()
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
// and the next one. And `cancelled`: when the booking was that IEC cancelled last, a closed row that still names them. Not once
// its time has passed, nor once they booked again, which sets a new `updated_at`. (The `NOT EXISTS`: they did so before that was here.)
export const studentTimes = async (db: Db, student: string) => {
  const { rows } = await db.execute<{ id: string; starts_at: string; length: number; adviser: string | null; meet_link: string; cancelled_at: string | null }>(sql`
    SELECT s.id, s.starts_at, s.length_minutes::int AS length, u.name AS adviser, s.meet_link, s.cancelled_at
    FROM consultation_slots s LEFT JOIN users u ON u.id = s.adviser_id
    WHERE s.booked_by_id = ${student} AND CASE WHEN s.cancelled_at IS NULL THEN s.starts_at + s.length_minutes * interval '1 minute' > now()
      ELSE s.updated_at = s.cancelled_at AND s.starts_at > now()
        AND NOT EXISTS (SELECT 1 FROM consultation_slots n WHERE n.booked_by_id = ${student} AND n.booked_at > s.cancelled_at) END
    ORDER BY s.cancelled_at DESC, s.starts_at`)
  const news = rows.find((s) => s.cancelled_at)
  return {
    bookings: rows.flatMap((s) => (s.cancelled_at ? [] : [{ id: s.id, startsAt: iso(s.starts_at), lengthMinutes: s.length, adviserName: s.adviser, meetLink: s.meet_link }])),
    cancelled: news && iso(news.starts_at),
  }
}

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

// A link that a student had for a meeting that has started, or for a booking that was cancelled or got another link: they
// could join whoever comes next. No lock: a change that is saved a moment later counts as coming after the opening, and
// other times that share its link stay (D-196).
// ponytail: reads every time (50,000 in five years); add a partial index if openings ever get slow.
export const refuseUsedLink = async (tx: Db, link: string) => {
  const { rowCount } = await tx.execute(sql`
    SELECT 1 FROM consultation_slots
    WHERE booked_at IS NOT NULL AND (cancelled_at IS NOT NULL OR starts_at <= now()) AND replace(lower(meet_link), '-', '') = ${meetRoom(link)} LIMIT 1`)
  if (rowCount) throw new APIError('A student has had this link for an earlier meeting, or for a booking that was cancelled or changed. Make a new Google Meet link and paste that one.', 400)
}

// Gives a time to an Adviser, or a new link to the same one. A booked time leaves its old link behind on a closed row of its
// own, for `refuseUsedLink`: the student has had it. That row names no Adviser: the database would lock the one who had the
// time, after the time itself, and two such changes at once could wait for each other for ever.
export const giveSlot = async (tx: Db, slot: string, adviser: string, meetLink: string | null) => {
  await lockAdviser(tx, adviser)
  const { rows } = await tx.execute<{ adviser_id: string; booked_by_id: string | null; meet_link: string; starts_at: string; length: number }>(sql`
    SELECT adviser_id, booked_by_id, meet_link, starts_at, length_minutes::int AS length FROM consultation_slots
    WHERE id = ${slot} AND cancelled_at IS NULL AND starts_at > now() FOR UPDATE`)
  if (!rows[0]) throw new APIError('This time has started already, or was withdrawn.', 409)
  const newLink = meetLink && meetRoom(meetLink) !== meetRoom(rows[0].meet_link)
  if (rows[0].adviser_id !== adviser && !newLink) throw new APIError('Another Adviser needs a new Google Meet link. The present one is known to the Adviser who had this time.', 400)
  if (newLink) await refuseUsedLink(tx, meetLink)
  await refuseOverlap(tx, adviser, iso(rows[0].starts_at), rows[0].length, slot)
  if (newLink) {
    await tx.execute(sql`
      INSERT INTO consultation_slots (starts_at, length_minutes, meet_link, booked_at, cancelled_at)
      SELECT starts_at, length_minutes, meet_link, booked_at, now() FROM consultation_slots WHERE id = ${slot} AND booked_by_id IS NOT NULL`)
  }
  await tx.execute(sql`
    UPDATE consultation_slots SET adviser_id = ${adviser}, meet_link = coalesce(${meetLink}, meet_link), updated_at = now() WHERE id = ${slot}`)
  return { ...rows[0], newLink }
}

// Someone who leaves or stops being an Adviser (doc 07 7.3). Runs in the transaction of that change, after it has
// locked the person. All future slots are locked first: a cancellation that is just being saved would otherwise be
// seen as booked by the delete and as free by the check, and stay behind. Closed ones whose link a student has had stay,
// for `refuseUsedLink`.
export const releaseSlots = async (tx: Db, adviser: string) => {
  const future = sql`adviser_id = ${adviser} AND starts_at > now()`
  await tx.execute(sql`SELECT 1 FROM consultation_slots WHERE ${future} ORDER BY id FOR UPDATE`)
  await tx.execute(sql`DELETE FROM consultation_slots WHERE ${future} AND booked_by_id IS NULL AND (cancelled_at IS NULL OR booked_at IS NULL)`)
  const { rowCount } = await tx.execute(sql`SELECT 1 FROM consultation_slots WHERE ${future} AND cancelled_at IS NULL`)
  if (rowCount) {
    throw new APIError(`This person still has ${rowCount} booked ${rowCount === 1 ? 'consultation' : 'consultations'}. Find them under Consultations, then withdraw them or give them to another Adviser first.`, 400)
  }
}

// Step 2 of deletePerson. Future bookings are cancelled as in cancelBooking, and the other times forget which staff member
// booked them; the database blanks the student there. Returns whom to tell, after the commit: not for times that were
// withdrawn before, which were told already.
export const freeBookings = async (tx: Db, student: string) => {
  const { rows } = await tx.execute<{ adviser_id: string; starts_at: string }>(sql`
    UPDATE consultation_slots SET booked_by_id = NULL, booked_by_staff_id = NULL, cancelled_at = now(), updated_at = now()
    WHERE booked_by_id = ${student} AND starts_at > now() AND cancelled_at IS NULL RETURNING adviser_id, starts_at`)
  await tx.execute(sql`
    UPDATE consultation_slots SET booked_by_id = NULL, booked_by_staff_id = NULL, updated_at = now()
    WHERE booked_by_id = ${student} AND booked_by_staff_id IS NOT NULL`)
  return rows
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
