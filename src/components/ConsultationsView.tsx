import { sql } from '@payloadcms/db-postgres'
import type { ListViewServerProps } from 'payload'
import { isAdviser, isId } from '../consultations/endpoints'
import { irishTime } from '../consultations/rules'
import { bookedSlots, openSlots } from '../consultations/slots'
import type { User } from '../payload-types'
import { ActionForm, ActionResult } from './ActionForm'

const TEXT = {
  title: 'Consultations',
  open: 'Open a block of time',
  openHelp: 'Irish time. The block is cut into 30-minute times, and all of them share the link, so let students in one by one. To get a link: in Google Meet, click New meeting, choose Create a meeting for later, then copy the link. Make a new link for each block: one that a student had for an earlier meeting, or for a booking that was cancelled or changed, is refused.',
  upcoming: 'Upcoming times',
  upcomingHelp:
    'Everyone sees every booking, and can book or cancel for a student who asks. A Meet link shows only to its own Adviser and to Admins. A cancelled or withdrawn time is closed. If a student had booked it, open it again with a new Meet link.',
  bookingFor: 'Booking for',
  stopBooking: 'Stop booking for this student',
  bookThis: 'Book for this student',
  bookOne: 'Book for a student',
  book: 'Book',
  email: 'Email address of the student account',
  cancelFor: 'Cancel for the student',
  askCancel: 'The student and the Adviser will be emailed, and the time is closed. Cancel this booking?',
  booked: 'Booked',
  bookedFor: 'Booked for',
  noneBooked: 'Nothing is booked.',
  freeTimes: 'Free',
  none: 'No times are open.',
  later: 'Later times',
  first: 'First times',
  openButton: 'Open these times',
  date: 'Date',
  start: 'Start',
  end: 'End',
  link: 'Google Meet link',
  adviser: 'Adviser',
  student: 'Student',
  bookedBy: 'Booked by',
  free: 'Free',
  withdraw: 'Withdraw',
  askBooked: 'A student has booked this time and will be emailed. Withdraw it?',
  askFree: 'Withdraw this time?',
  give: 'Give to another Adviser',
  change: 'Change',
  newLink: 'New Google Meet link (always needed for another Adviser; for the same one, empty keeps the present link)',
  refused: 'You are not allowed to see this page.',
}

const PAGE = '/admin/collections/consultation-slots'

// Replaces Payload's list at /admin/collections/consultation-slots.
export const ConsultationsView = async ({ payload, user, searchParams }: Pick<ListViewServerProps, 'payload' | 'user' | 'searchParams'>) => {
  if (!(await isAdviser({ payload, user: user ?? null }))) return <p>{TEXT.refused}</p>
  const me = user as User
  const { drizzle } = payload.db
  const [student] = isId(searchParams?.student)
    ? (await drizzle.execute<{ id: string; name: string; email: string }>(sql`SELECT id, name, email FROM accounts WHERE id = ${searchParams.student} AND kind = 'student' AND _verified`)).rows
    : []
  const from = typeof searchParams?.from === 'string' && !isNaN(Date.parse(searchParams.from)) ? new Date(searchParams.from).toISOString() : null
  const all = await bookedSlots(drizzle, me)
  const booked = student ? all.filter((s) => s.student_id === student.id) : all
  const open = await openSlots(drizzle, me, from)
  const others =
    me.role === 'admin'
      ? (await drizzle.execute<{ id: string; name: string }>(sql`SELECT id, name FROM users WHERE deactivated_at IS NULL AND role IN ('admin', 'adviser') ORDER BY name`)).rows
      : []
  const item = (s: (typeof booked)[number]) => (
    <li key={s.id}>
      <h4>{irishTime(s.starts_at)}</h4>
      <p>
        {TEXT.adviser}: {s.adviser}
        <br />
        {s.student ? `${TEXT.student}: ${s.student}, ${s.student_email}` : TEXT.free}
        {s.booked_by_staff && (
          <>
            <br />
            {TEXT.bookedBy} {s.booked_by_staff}
          </>
        )}
        {s.meet_link && (
          <>
            <br />
            <a href={s.meet_link}>{s.meet_link}</a>
          </>
        )}
      </p>
      {s.bookable && !s.student_id && student && (
        <ActionForm top path="/consultation-slots/book-for" button={TEXT.bookThis} about={irishTime(s.starts_at)} fixed={{ slot: s.id, student: student.id }} />
      )}
      {s.bookable && !s.student_id && !student && (
        <details>
          <summary>{TEXT.bookOne}</summary>
          <ActionForm top path="/consultation-slots/book-for" button={TEXT.book} about={irishTime(s.starts_at)} fixed={{ slot: s.id }}>
            <p>
              <label>
                {TEXT.email} <input type="email" name="email" autoComplete="off" required />
              </label>
            </p>
          </ActionForm>
        </details>
      )}
      {!s.started && s.student_id && (
        <ActionForm top path="/consultation-slots/cancel-for" button={TEXT.cancelFor} about={irishTime(s.starts_at)} fixed={{ slot: s.id, student: s.student_id }} ask={TEXT.askCancel} />
      )}
      {!s.started && (s.adviser_id === me.id || me.role === 'admin') && (
        <ActionForm
          top
          path="/consultation-slots/withdraw"
          button={TEXT.withdraw}
          about={irishTime(s.starts_at)}
          fixed={{ slot: s.id }}
          ask={s.student ? TEXT.askBooked : TEXT.askFree}
        />
      )}
      {!s.started && s.student && me.role === 'admin' && (
        <details>
          <summary>{TEXT.give}</summary>
          <ActionForm top path="/consultation-slots/reassign" button={TEXT.change} about={irishTime(s.starts_at)} fixed={{ slot: s.id }}>
            <p>
              <label>
                {TEXT.adviser}{' '}
                <select name="adviser" defaultValue={s.adviser_id}>
                  {others.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
              </label>
            </p>
            <p>
              <label>
                {TEXT.newLink} <input type="url" name="meetLink" />
              </label>
            </p>
          </ActionForm>
        </details>
      )}
    </li>
  )
  return (
    <div className="gutter--left gutter--right">
      <h1>{TEXT.title}</h1>
      <ActionResult />
      <h2>{TEXT.open}</h2>
      <p>{TEXT.openHelp}</p>
      <ActionForm top path="/consultation-slots/open" button={TEXT.openButton} keep>
        <p>
          <label>
            {TEXT.date} <input type="date" name="date" required />
          </label>
        </p>
        <p>
          <label>
            {TEXT.start} <input type="time" name="start" required />
          </label>
        </p>
        <p>
          <label>
            {TEXT.end} <input type="time" name="end" required />
          </label>
        </p>
        <p>
          <label>
            {TEXT.link} <input type="url" name="meetLink" placeholder="https://meet.google.com/abc-defg-hij" required />
          </label>
        </p>
      </ActionForm>
      <h2>{TEXT.upcoming}</h2>
      <p>{TEXT.upcomingHelp}</p>
      {student && (
        <p>
          {TEXT.bookingFor} {student.name}, {student.email}. <a href={PAGE}>{TEXT.stopBooking}</a>
        </p>
      )}
      <h3>{student ? `${TEXT.bookedFor} ${student.name}` : TEXT.booked}</h3>
      {booked.length ? <ul>{booked.map(item)}</ul> : <p>{TEXT.noneBooked}</p>}
      <h3>{TEXT.freeTimes}</h3>
      {open.slots.length ? <ul>{open.slots.map(item)}</ul> : <p>{TEXT.none}</p>}
      {from && (
        <p>
          <a href={`${PAGE}${student ? `?student=${student.id}` : ''}`}>{TEXT.first}</a>
        </p>
      )}
      {open.later && <a href={`${PAGE}?from=${encodeURIComponent(open.later)}${student ? `&student=${student.id}` : ''}`}>{TEXT.later}</a>}
    </div>
  )
}
