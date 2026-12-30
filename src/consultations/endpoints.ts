import { sql } from '@payloadcms/db-postgres'
import { APIError, Forbidden, UnauthorizedError, type Endpoint, type PayloadRequest } from 'payload'
import { totpAccess } from 'payload-totp'
import { advisers } from '../access'
import { post, signedInStudent, tooMany } from '../accounts/endpoints'
import { cleanEmail } from '../accounts/rules'
import { UUID } from '../collections/SavedItems'
import { overLimit } from '../db/formRate'
import { later } from '../later'
import type { User } from '../payload-types'
import { cleanMeetLink, irishTime, readBlock, SLOT_MINUTES } from './rules'
import { bookSlot, cancelBooking, freeSlots, giveSlot, lockAdviser, noStudent, refuseOverlap, refuseUsedLink, studentTimes, tellTime } from './slots'

export const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)
export const idOf = (value: unknown, what: string): string => {
  if (!isId(value)) throw new APIError(`Send the id of the ${what}.`, 400)
  return value
}

export const isAdviser = async (req: Pick<PayloadRequest, 'user' | 'payload'>) => (await totpAccess(advisers)({ req: req as PayloadRequest })) === true
// Custom endpoints skip the access rules and 2-step, so each staff one asks here.
export const signedInAdviser = async (req: PayloadRequest): Promise<User> => {
  if (!req.user) throw new UnauthorizedError(req.t)
  if (!(await isAdviser(req))) throw new Forbidden(req.t)
  return req.user as User
}

// ---- Students ----

const book = post('/book', async (req, body) => {
  const { payload } = req
  const student = signedInStudent(req)
  const slot = idOf(body.slot, 'time')
  if (await overLimit(req, '/consultation-slots/book', { who: student.id, max: 5 })) return tooMany() // each one emails two people, and so does its cancellation, which is never refused
  const { adviser_id, starts_at } = await payload.db.drizzle.transaction((tx) => bookSlot(tx, student.id, slot))
  later(payload, () =>
    Promise.all([tellTime(payload, 'slotBooked', 'accounts', student.id, starts_at), tellTime(payload, 'slotBooked', 'users', adviser_id, starts_at)]),
  )
  return Response.json({ message: 'Your consultation is booked.' })
})

const cancel = post('/cancel', async (req, body) => {
  const { payload } = req
  const student = signedInStudent(req)
  const slot = idOf(body.slot, 'time')
  const freed = await cancelBooking(payload.db.drizzle, student.id, slot)
  if (!freed) {
    // A page that was open when IEC cancelled it.
    const { rows } = await payload.db.drizzle.execute<{ starts_at: string }>(sql`
      SELECT starts_at FROM consultation_slots WHERE id = ${slot} AND booked_by_id = ${student.id} AND cancelled_at IS NOT NULL`)
    if (rows[0]) throw new APIError(`IEC cancelled your consultation of ${irishTime(rows[0].starts_at)}. Please book another.`, 409)
  }
  if (!freed) throw new APIError('This is not a booking you can cancel. It may have started already.', 409)
  later(payload, () =>
    Promise.all([
      tellTime(payload, 'bookingCancelled', 'accounts', student.id, freed.starts_at),
      tellTime(payload, 'bookingCancelled', 'users', freed.adviser_id, freed.starts_at),
    ]),
  )
  return Response.json({ message: 'Your consultation is cancelled.' })
})

const free: Endpoint = {
  path: '/free',
  method: 'get',
  handler: async (req) => {
    signedInStudent(req)
    return Response.json({ slots: await freeSlots(req.payload.db.drizzle) })
  },
}
const mine: Endpoint = {
  path: '/mine',
  method: 'get',
  handler: async (req) => Response.json({ bookings: (await studentTimes(req.payload.db.drizzle, signedInStudent(req).id)).bookings }),
}

// ---- Staff ----

// "Ann Example, Thursday 28 January 2027 at 10:00 ...": which booking an answer is about.
const about = async ({ payload }: PayloadRequest, student: string | null, startsAt: string) => {
  const { rows } = student ? await payload.db.drizzle.execute<{ name: string }>(sql`SELECT name FROM accounts WHERE id = ${student}`) : { rows: [] }
  return [...rows.map((r) => r.name), irishTime(startsAt)].join(', ')
}

const badLink = () => new APIError('This is not the link of one meeting. In Google Meet, click New meeting, choose Create a meeting for later, then copy the link. It looks like https://meet.google.com/abc-defg-hij.', 400)

// A block of time becomes one row per 30 minutes (D-196). For oneself only.
const open = post('/open', async (req, body) => {
  const me = await signedInAdviser(req)
  const block = readBlock(body)
  if ('error' in block) throw new APIError(block.error, 400)
  const meetLink = cleanMeetLink(body.meetLink)
  if (!meetLink) throw badLink()
  const start = block.first.toISOString()
  await req.payload.db.drizzle.transaction(async (tx) => {
    await lockAdviser(tx, me.id)
    await refuseUsedLink(tx, meetLink)
    await refuseOverlap(tx, me.id, start, block.count * SLOT_MINUTES)
    await tx.execute(sql`
      INSERT INTO consultation_slots (adviser_id, starts_at, length_minutes, meet_link)
      SELECT ${me.id}, ${start}::timestamptz + n * ${SLOT_MINUTES}::int * interval '1 minute', ${SLOT_MINUTES}::int, ${meetLink}
      FROM generate_series(0, ${block.count}::int - 1) n`)
  })
  return Response.json({ message: `${block.count} ${block.count === 1 ? 'time' : 'times'} opened.` })
})

// The Adviser's own, or any for an Admin. The booking stays on the row as a record; it no longer counts.
const withdraw = post('/withdraw', async (req, body) => {
  const { payload } = req
  const me = await signedInAdviser(req)
  const { rows } = await payload.db.drizzle.execute<{ adviser_id: string; booked_by_id: string | null; starts_at: string }>(sql`
    UPDATE consultation_slots SET cancelled_at = now(), updated_at = now()
    WHERE id = ${idOf(body.slot, 'time')} AND (adviser_id = ${me.id} OR ${me.role === 'admin'}) AND cancelled_at IS NULL AND starts_at > now()
    RETURNING adviser_id, booked_by_id, starts_at`)
  if (!rows[0]) throw new APIError('This is not a time you can withdraw. It may have started already.', 409)
  const { adviser_id, booked_by_id, starts_at } = rows[0]
  if (booked_by_id) {
    later(payload, () =>
      Promise.all([
        tellTime(payload, 'slotWithdrawn', 'accounts', booked_by_id, starts_at),
        ...(adviser_id === me.id ? [] : [tellTime(payload, 'slotWithdrawn', 'users', adviser_id, starts_at)]),
      ]),
    )
  }
  return Response.json({ message: `Withdrawn: ${await about(req, booked_by_id, starts_at)}.${booked_by_id ? ' The student gets an email.' : ''}` })
})

// For a student who phones or writes (D-206), in any Adviser's time. The student is named by exact email, or by id from
// their thread. The limit keeps anyone from trying long lists of addresses.
const bookFor = post('/book-for', async (req, body) => {
  const { payload } = req
  const me = await signedInAdviser(req)
  const slot = idOf(body.slot, 'time')
  const email = cleanEmail(body.email)
  const id = body.student === undefined ? null : idOf(body.student, 'student')
  if (!id === !email || /\p{Cc}/u.test(email)) throw new APIError('Send the email address of the student, or the id.', 400)
  if (await overLimit(req, '/consultation-slots/book-for', { who: me.id, max: 30 })) return tooMany()
  const { student, adviser_id, starts_at } = await payload.db.drizzle.transaction(async (tx) => {
    const student = id ?? (await tx.execute<{ id: string }>(sql`SELECT id FROM accounts WHERE email = ${email}`)).rows[0]?.id
    if (!student) throw noStudent()
    return { student, ...(await bookSlot(tx, student, slot, undefined, me.id)) }
  })
  later(payload, () =>
    Promise.all([tellTime(payload, 'bookedForYou', 'accounts', student, starts_at), tellTime(payload, 'slotBooked', 'users', adviser_id, starts_at)]),
  )
  return Response.json({ message: `Booked: ${await about(req, student, starts_at)}. The student and the Adviser get an email.` })
})

// `student` is the one the page showed, so an old page cannot cancel the booking of whoever came next.
const cancelFor = post('/cancel-for', async (req, body) => {
  const { payload } = req
  await signedInAdviser(req)
  const student = idOf(body.student, 'student')
  const freed = await cancelBooking(payload.db.drizzle, student, idOf(body.slot, 'time'), undefined, true)
  if (!freed) throw new APIError('This booking has changed or started already. Reload the page.', 409)
  later(payload, () =>
    Promise.all([
      tellTime(payload, 'cancelledForYou', 'accounts', student, freed.starts_at),
      tellTime(payload, 'bookingCancelled', 'users', freed.adviser_id, freed.starts_at),
    ]),
  )
  return Response.json({ message: `Cancelled: ${await about(req, student, freed.starts_at)}. The student and the Adviser get an email.` })
})

// Before someone leaves, an Admin gives their booked times to another Adviser (doc 07 7.3), always with a new link: the one
// who leaves knows the old one.
const reassign = post('/reassign', async (req, body) => {
  const { payload } = req
  const me = await signedInAdviser(req)
  if (me.role !== 'admin') throw new Forbidden(req.t)
  const [slot, adviser] = [idOf(body.slot, 'time'), idOf(body.adviser, 'Adviser')]
  const meetLink = body.meetLink ? cleanMeetLink(body.meetLink) : null
  if (body.meetLink && !meetLink) throw badLink()
  const moved = await payload.db.drizzle.transaction((tx) => giveSlot(tx, slot, adviser, meetLink))
  const { booked_by_id, starts_at } = moved
  if (booked_by_id && moved.newLink) { // another Adviser always comes with a new link
    later(payload, () =>
      Promise.all([
        tellTime(payload, 'consultationChanged', 'accounts', booked_by_id, starts_at),
        ...(moved.adviser_id === adviser ? [] : [tellTime(payload, 'slotBooked', 'users', adviser, starts_at)]),
      ]),
    )
  }
  return Response.json({ message: `Changed: ${await about(req, booked_by_id, starts_at)}.` })
})

export const slotEndpoints = [free, mine, book, cancel, open, withdraw, bookFor, cancelFor, reassign]
