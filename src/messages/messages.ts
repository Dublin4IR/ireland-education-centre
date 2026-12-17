import { sql } from '@payloadcms/db-postgres'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import { APIError, type Endpoint, type Payload, type PayloadRequest } from 'payload'
import { accountId } from '../access'
import { emails } from '../accounts/emails'
import { post, signedInStudent, tooMany } from '../accounts/endpoints'
import { idOf, signedInAdviser } from '../consultations/endpoints'
import { iso, tell, type Db } from '../consultations/slots'
import { overLimit } from '../db/formRate'
import { later } from '../later'

// Reads and writes of `messages`: one thread per student, shared by all Advisers (T1-31, D-129).

const PAGE = 50
export const MAX_BODY = 5000 // counted as a browser's `maxlength` does

// Text only. It is stored as typed and shown as text. Postgres cannot store a NUL character, and no message needs the
// other control characters.
export const messageError = (body: unknown): string | null => {
  if (typeof body !== 'string' || !body.trim()) return 'Write a message first.'
  if (body.length > MAX_BODY) return `A message can have ${MAX_BODY} characters at most.`
  return /[^\P{Cc}\n\r\t]/u.test(body) ? 'The message holds characters that cannot be sent.' : null
}
const bodyOf = (body: unknown): string => {
  const message = messageError(body)
  if (message) throw new APIError(message, 400)
  return (body as string).trim()
}

// The share lock waits for an account that is just being deleted, and then nothing is written.
const write = async (db: Db, student: string, sender: 'sender_user_id' | 'sender_account_id', senderId: string, body: string) =>
  (
    await db.execute<{ id: string }>(sql`
      INSERT INTO messages (student_id, ${sql.identifier(sender)}, body)
      SELECT id, ${senderId}, ${body} FROM accounts WHERE id = ${student} AND kind = 'student' FOR KEY SHARE
      RETURNING id`)
  ).rows[0] as { id: string } | undefined

// Every active Adviser, or the Admins when there is none. Nobody when an earlier message of the same clock hour waits
// already, so a student who writes five in a row sends one email. An hour later the next one emails again: one lost
// email must not silence a thread.
export const whomToTell = async (db: Db, student: string, message: string) =>
  (
    await db.execute<{ id: string }>(sql`
    SELECT id FROM users WHERE deactivated_at IS NULL
      AND role = (CASE WHEN EXISTS (SELECT 1 FROM users WHERE role = 'adviser' AND deactivated_at IS NULL) THEN 'adviser' ELSE 'admin' END)::enum_users_role
      AND NOT EXISTS (
        SELECT 1 FROM messages m, messages new WHERE new.id = ${message} AND m.student_id = ${student} AND m.read_at IS NULL
          AND m.sender_account_id IS NOT NULL AND m.created_at >= date_trunc('hour', new.created_at) AND (m.created_at, m.id) < (new.created_at, new.id))`)
  ).rows
const tellAdvisers = async (payload: Payload, student: string, message: string) => {
  const advisers = await whomToTell(payload.db.drizzle, student, message)
  await Promise.all(advisers.map(({ id }) => tell(payload, 'users', id, (name) => emails.newMessage(name, 'staff'))))
}

// Marks what the other side wrote, up to and including the message `upTo`, so one that came in meanwhile stays unread.
export const mark = (db: Db, upTo: string, mayRead: SQL) =>
  db.execute(sql`
    UPDATE messages m SET read_at = now(), updated_at = now() FROM messages seen
    WHERE seen.id = ${upTo} AND m.student_id = seen.student_id AND m.created_at <= seen.created_at AND m.read_at IS NULL AND ${mayRead}`)

const send = post('/send', async (req, body) => {
  const { payload } = req
  const student = signedInStudent(req)
  const text = bodyOf(body.body)
  if (await overLimit(req, '/messages/send', { who: student.id, max: 30 })) return tooMany()
  const message = await write(payload.db.drizzle, student.id, 'sender_account_id', student.id, text)
  if (!message) throw new APIError('Sign in again and retry.', 401)
  later(payload, () => tellAdvisers(payload, student.id, message.id))
  return Response.json({ message: 'Sent.' })
})

// An answer also marks what it answers (`upTo`, the newest message the page showed), or the next message of that student
// would email nobody.
const reply = post('/reply', async (req, body) => {
  const { payload } = req
  const me = await signedInAdviser(req)
  const student = idOf(body.student, 'student')
  const text = bodyOf(body.body)
  const upTo = body.upTo === undefined ? null : idOf(body.upTo, 'newest message you have seen')
  await payload.db.drizzle.transaction(async (tx) => {
    if (!(await write(tx, student, 'sender_user_id', me.id, text))) throw new APIError('Not found.', 404)
    if (upTo) await mark(tx, upTo, sql`m.student_id = ${student} AND m.sender_account_id IS NOT NULL`)
  })
  later(payload, () => tell(payload, 'accounts', student, (name) => emails.newMessage(name, 'student')))
  return Response.json({ message: 'Sent.' })
})

// The answer is the same whether or not the message exists.
const read = post('/read', async (req, body) => {
  const student = accountId(req.user) ? signedInStudent(req).id : null
  if (!student) await signedInAdviser(req)
  const upTo = idOf(body.upTo, 'newest message you have seen')
  const mayRead = student ? sql`m.student_id = ${student} AND m.sender_account_id IS NULL` : sql`m.sender_account_id IS NOT NULL`
  await mark(req.payload.db.drizzle, upTo, mayRead)
  return Response.json({ message: 'Marked as read.' })
})

// One page of a thread, newest first; `before` is the id of the oldest message already shown.
export const thread = async (db: Db, student: string, before: string | null = null) => {
  const { rows } = await db.execute<{ id: string; body: string; at: string; read_at: string | null; from_student: boolean; staff: string | null }>(sql`
    SELECT m.id, m.body, m.created_at AS at, m.read_at, m.sender_account_id IS NOT NULL AS from_student, u.name AS staff
    FROM messages m LEFT JOIN users u ON u.id = m.sender_user_id
    WHERE m.student_id = ${student}
      ${before ? sql`AND (m.created_at, m.id) < (SELECT b.created_at, b.id FROM messages b WHERE b.id = ${before} AND b.student_id = ${student})` : sql``}
    ORDER BY m.created_at DESC, m.id DESC LIMIT ${PAGE + 1}`)
  const messages = rows.slice(0, PAGE).map((m) => ({
    id: m.id,
    from: m.from_student ? ('student' as const) : ('iec' as const),
    senderName: m.staff, // who answered (user model 2.1); null for the student's own
    body: m.body,
    sentAt: iso(m.at),
    unread: !m.read_at,
  }))
  return { messages, hasOlder: rows.length > PAGE }
}

const queryId = (req: PayloadRequest, name: string) => {
  const value = new URL(req.url ?? '', 'http://x').searchParams.get(name)
  return value === null ? null : idOf(value, 'message')
}
const mine: Endpoint = {
  path: '/mine',
  method: 'get',
  handler: async (req) => {
    const { id } = signedInStudent(req)
    const { messages, hasOlder } = await thread(req.payload.db.drizzle, id, queryId(req, 'before'))
    // Whether IEC has opened the student's own message is not told.
    return Response.json({ messages: messages.map((m) => ({ ...m, unread: m.from === 'iec' && m.unread })), hasOlder })
  },
}

export type Row = { student: string; name: string; email: string; unread: number; latest: string }
// For the staff page, after isAdviser: every thread with unread messages from the student, longest waiting first, then
// the threads of the newest 500 messages. `before` pages back through older ones.
// At most 200 are listed as waiting. The rest say so among the others, and move up as those are answered.
export const inbox = async (db: Db, before: string | null = null) => {
  const { rows: allWaiting } = await db.execute<Row>(sql`
    SELECT a.id AS student, a.name, a.email, w.unread, w.latest FROM (
      SELECT student_id, count(*)::int AS unread, min(created_at) AS since, max(created_at) AS latest FROM messages
      WHERE read_at IS NULL AND sender_account_id IS NOT NULL GROUP BY student_id
    ) w JOIN accounts a ON a.id = w.student_id ORDER BY w.since`)
  const waiting = allWaiting.slice(0, 200)
  const unread = new Map(allWaiting.map((w) => [w.student, w.unread]))
  // One row per thread, or a single one without a student when all of them have newer messages: `oldest` is always there.
  const { rows: recent } = await db.execute<Omit<Row, 'unread'> & { oldest: string | null; seen: number }>(sql`
    WITH newest AS (SELECT student_id, created_at FROM messages WHERE created_at < coalesce(${before}::timestamptz, 'infinity') ORDER BY created_at DESC LIMIT 500)
    SELECT t.*, w.oldest, w.seen FROM (SELECT min(created_at) AS oldest, count(*)::int AS seen FROM newest) w LEFT JOIN (
      SELECT a.id AS student, a.name, a.email, n.latest
      FROM (SELECT student_id, max(created_at) AS latest FROM newest GROUP BY student_id) n JOIN accounts a ON a.id = n.student_id
      WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.student_id = n.student_id AND m.created_at >= ${before}::timestamptz)
    ) t ON true ORDER BY t.latest DESC`)
  const shown = new Set(waiting.map((w) => w.student))
  return {
    waiting,
    recent: recent.filter((r) => r.student && !shown.has(r.student)).map((r) => ({ ...r, unread: unread.get(r.student) ?? 0 })),
    older: recent[0].seen === 500 ? iso(recent[0].oldest) : null,
  }
}

export const messageEndpoints = [mine, send, reply, read]
