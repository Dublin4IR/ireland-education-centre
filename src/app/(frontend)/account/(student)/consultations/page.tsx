import { freeSlots, studentTimes } from '../../../../../consultations/slots'
import { BookForm, CancelForm, FreeTimes } from '../../_lib/forms'
import { one, type Query } from '../../_lib/next'
import { Done, Facts, IecCancelled } from '../../_lib/parts'
import { student } from '../../_lib/session'
import { text } from '../../_lib/text'
import { Time, ZoneNote } from '../../_lib/Time'

export const metadata = { title: text.consultations.title }
const t = text.consultations

export default async function ConsultationsPage({ searchParams }: { searchParams: Query }) {
  const { payload, user } = await student('/account/consultations')
  const db = payload.db.drizzle
  const now = new Date()
  const [mine, free] = await Promise.all([studentTimes(db, user.id), freeSlots(db)])
  const bookings = mine.bookings.map((b) => ({ ...b, started: new Date(b.startsAt) <= now }))
  // One that has started does not stand in the way of the next.
  const waits = bookings.some((b) => !b.started)
  const slots = free.map(({ id, startsAt }) => ({ id, startsAt }))
  return (
    <>
      <h1>{t.title}</h1>
      <Done what={one((await searchParams).done)} when={{ booked: waits, cancelled: !waits }} />
      <IecCancelled at={mine.cancelled} />
      <p>{t.intro}</p>
      {bookings.length ? (
        <>
          <h2>{t.yours}</h2>
          <ZoneNote />
          {bookings.map((b) => (
            <div key={b.id}>
              <Facts
                of={[
                  [t.when, <Time key="t" at={b.startsAt} />],
                  [t.length, t.minutes(b.lengthMinutes)],
                  [t.adviser, b.adviserName ?? text.none],
                ]}
              />
              <p>
                <a href={b.meetLink} rel="noreferrer">
                  {t.meet}
                </a>
              </p>
              {b.started ? <p>{t.started}</p> : <CancelForm slot={b.id} />}
            </div>
          ))}
        </>
      ) : null}
      {waits ? (
        <>
          <h2>{t.free}</h2>
          {slots.length ? (
            <>
              <p>{t.onlyOne}</p>
              <FreeTimes slots={slots} />
            </>
          ) : (
            <p>{t.noneToLookAt}</p>
          )}
        </>
      ) : (
        <>
          <h2>{t.book}</h2>
          {slots.length ? (
            <BookForm slots={slots} />
          ) : (
            <p>
              {t.none} <a href="/account/messages">{text.messages.write}</a>
            </p>
          )}
        </>
      )}
    </>
  )
}
