import { isId } from '../../../../../consultations/endpoints'
import { MAX_BODY, thread } from '../../../../../messages/messages'
import { MarkRead, MessageForm } from '../../_lib/forms'
import { one, type Query } from '../../_lib/next'
import { Typed } from '../../_lib/parts'
import { student } from '../../_lib/session'
import { text } from '../../_lib/text'
import { Time, ZoneNote } from '../../_lib/Time'

export const metadata = { title: text.messages.title }
const t = text.messages

export default async function MessagesPage({ searchParams }: { searchParams: Query }) {
  const asked = one((await searchParams).before)
  const before = isId(asked) ? asked : null
  const { payload, user } = await student(before ? `/account/messages?before=${before}` : '/account/messages')
  const { messages, hasOlder } = await thread(payload.db.drizzle, user.id, before)
  // Whether IEC has opened the student's own message is not told, as in GET /api/messages/mine.
  const unread = messages.filter((m) => m.from === 'iec' && m.unread)
  return (
    <>
      <h1>{t.title}</h1>
      <h2>{t.write}</h2>
      <MessageForm max={MAX_BODY} newest={messages.find((m) => m.from === 'student')?.body} />
      <h2>{t.thread}</h2>
      {before ? (
        <p>
          <a href="/account/messages">{t.newest}</a>
        </p>
      ) : null}
      {messages.length ? <ZoneNote /> : <p>{t.none}</p>}
      <ul>
        {messages.map((m) => (
          <li key={m.id}>
            <p>
              <strong>{m.from === 'student' ? t.you : [m.senderName, t.iec].filter(Boolean).join(', ')}</strong> <Time at={m.sentAt} />
              {unread.includes(m) ? <em> {t.isNew}</em> : null}
            </p>
            <Typed>{m.body}</Typed>
          </li>
        ))}
      </ul>
      {unread.length ? <MarkRead upTo={messages[0].id} /> : null}
      {hasOlder ? (
        <p>
          <a href={`/account/messages?before=${messages.at(-1)!.id}`}>{t.older}</a>
        </p>
      ) : null}
    </>
  )
}
