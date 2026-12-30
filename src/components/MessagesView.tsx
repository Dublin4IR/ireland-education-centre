import { sql } from '@payloadcms/db-postgres'
import type { ListViewServerProps } from 'payload'
import { isAdviser, isId } from '../consultations/endpoints'
import { irishTime } from '../consultations/rules'
import { inbox, thread, type Row } from '../messages/messages'
import { loginOf } from '../typed'
import { ActionForm } from './ActionForm'
import { ReplyBox } from './ReplyBox'

const TEXT = {
  title: 'Messages',
  unread: 'Unread',
  noUnread: 'Nothing is waiting.',
  others: 'Other conversations',
  none: 'None.',
  older: 'Older conversations',
  back: 'All messages',
  newestFirst: 'Newest first.',
  olderMessages: 'Older messages',
  gone: 'This student does not exist any more.',
  book: 'Book a consultation for this student',
  markRead: 'Mark as read',
  reply: 'Reply',
  send: 'Send',
  unreadNote: ', unread',
  notReadByStudent: ', not read by the student yet',
  staff: 'Staff',
  iec: '(IEC)',
  unreadCount: 'unread',
  last: 'last message',
  refused: 'You are not allowed to see this page.',
}
const PAGE = '/admin/collections/messages'

const Thread = async ({ payload, me, login, student, before }: { payload: ListViewServerProps['payload']; me: string; login?: number; student: string; before: string | null }) => {
  const { drizzle } = payload.db
  const [person] = (await drizzle.execute<{ name: string; email: string }>(sql`SELECT name, email FROM accounts WHERE id = ${student} AND kind = 'student'`)).rows
  if (!person) return <h1>{TEXT.gone}</h1>
  const { messages, hasOlder } = await thread(drizzle, student, before)
  const waiting = messages.find((m) => m.from === 'student' && m.unread)
  return (
    <>
      <h1>{person.name}</h1>
      <p>{person.email}</p>
      <p>
        <a href={`/admin/collections/consultation-slots?student=${student}`}>{TEXT.book}</a>
      </p>
      {/* Not on opening the page: the inbox is shared, and an Admin who only looks must not hide it from the Advisers. */}
      {waiting && <ActionForm path="/messages/read" button={TEXT.markRead} fixed={{ upTo: waiting.id }} />}
      <ActionForm path="/messages/reply" button={TEXT.send} fixed={{ student, as: me, ...(waiting && { upTo: waiting.id }) }}>
        <ReplyBox key={`${me} ${student}`} me={me} login={login} student={student} label={TEXT.reply} newest={messages.find((m) => m.from === 'iec')?.body} />
      </ActionForm>
      <p>{TEXT.newestFirst}</p>
      <ol>
        {messages.map((m) => (
          <li key={m.id}>
            <h2>
              {m.from === 'student' ? person.name : `${m.senderName ?? TEXT.staff} ${TEXT.iec}`}, {irishTime(m.sentAt)}
              {m.unread && (m.from === 'student' ? TEXT.unreadNote : TEXT.notReadByStudent)}
            </h2>
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.body}</p>
          </li>
        ))}
      </ol>
      {hasOlder && <a href={`${PAGE}?student=${student}&before=${messages.at(-1)!.id}`}>{TEXT.olderMessages}</a>}
    </>
  )
}

const Threads = ({ threads, none }: { threads: Row[]; none: string }) =>
  threads.length ? (
    <ul>
      {threads.map((t) => (
        <li key={t.student}>
          <a href={`${PAGE}?student=${t.student}`}>
            {t.name}, {t.email}
          </a>
          {t.unread > 0 && `, ${t.unread} ${TEXT.unreadCount}`}, {TEXT.last} {irishTime(t.latest)}
        </li>
      ))}
    </ul>
  ) : (
    <p>{none}</p>
  )

// Replaces Payload's list at /admin/collections/messages: the threads, or one of them with ?student=<id>.
// Everything a student wrote is printed by React as text.
export const MessagesView = async ({ payload, user, searchParams }: Pick<ListViewServerProps, 'payload' | 'user' | 'searchParams'>) => {
  if (!(await isAdviser({ payload, user: user ?? null }))) return <p>{TEXT.refused}</p>
  const { student, before } = searchParams ?? {}
  const gutter = 'gutter--left gutter--right'
  if (isId(student)) {
    return (
      <div className={gutter}>
        <p>
          <a href={PAGE}>{TEXT.back}</a>
        </p>
        {await Thread({ payload, me: String(user!.id), login: loginOf(user), student, before: isId(before) ? before : null })}
      </div>
    )
  }
  const since = typeof before === 'string' && !isNaN(Date.parse(before)) ? new Date(before).toISOString() : null
  const { waiting, recent, older } = await inbox(payload.db.drizzle, since)
  return (
    <div className={gutter}>
      <h1>{TEXT.title}</h1>
      <h2>{TEXT.unread}</h2>
      <Threads threads={waiting} none={TEXT.noUnread} />
      <h2>{TEXT.others}</h2>
      <Threads threads={recent} none={TEXT.none} />
      {older && <a href={`${PAGE}?before=${encodeURIComponent(older)}`}>{TEXT.older}</a>}
    </div>
  )
}
