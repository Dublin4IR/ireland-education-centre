import { statusLabels } from '../../../../collections/Applications'
import { studentTimes } from '../../../../consultations/slots'
import { thread } from '../../../../messages/messages'
import { IecCancelled } from '../_lib/parts'
import { student } from '../_lib/session'
import { text } from '../_lib/text'
import { Time } from '../_lib/Time'

export const metadata = { title: text.home.title }

export default async function AccountPage() {
  const { payload, user } = await student('/account')
  const db = payload.db.drizzle
  const [{ bookings, cancelled }, { docs: open }, statuses, { messages, hasOlder }] = await Promise.all([
    studentTimes(db, user.id),
    payload.find({
      collection: 'applications', where: { closedAt: { exists: false } }, sort: '-createdAt', select: { courseTitle: true, partnerName: true, status: true },
      joins: false, depth: 0, pagination: false, overrideAccess: false, user,
    }),
    statusLabels(payload),
    thread(db, user.id),
  ])
  const now = new Date()
  const next = bookings.find((b) => new Date(b.startsAt) > now)
  const running = bookings.some((b) => new Date(b.startsAt) <= now)
  const fromIec = messages.filter((m) => m.from === 'iec')
  const unread = fromIec.filter((m) => m.unread).length
  return (
    <>
      <h1>{text.home.title}</h1>
      <p style={{ overflowWrap: 'anywhere' }}>{text.home.hello(user.name)}</p>
      <h2>{text.home.consultation}</h2>
      <IecCancelled at={cancelled} />
      {running ? (
        <p>
          {text.home.running} <a href="/account/consultations">{text.home.join}</a>
        </p>
      ) : null}
      {next ? (
        <p>
          <Time at={next.startsAt} />. <a href="/account/consultations">{text.home.open}</a>
        </p>
      ) : running ? null : (
        <p>
          {text.home.noConsultation} <a href="/account/consultations">{text.home.book}</a>
        </p>
      )}
      <h2>{text.home.applications}</h2>
      {open.length ? (
        <ul>
          {open.map((a) => (
            <li key={a.id}>
              <a href={`/account/applications/${a.id}`}>
                {a.courseTitle}, {a.partnerName}
              </a>
              : {statuses.find((s) => s.key === a.status)?.label ?? a.status}
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {text.home.noApplications} <a href="/courses">{text.start.courses}</a>
        </p>
      )}
      <h2>{text.home.messages}</h2>
      <p>
        {/* Counted in the newest 50. Reading marks everything up to the newest, so older unread ones mean all of these are. */}
        {text.home.unread(unread, hasOlder && unread > 0 && unread === fromIec.length)} <a href="/account/messages">{text.home.read}</a>
      </p>
    </>
  )
}
