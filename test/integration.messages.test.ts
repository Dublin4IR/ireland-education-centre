import type { Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, fakeMail, settle, waiting } from './accounts.helpers'
import { payloadInstance, staff } from './helpers'
import { staffMember, students } from './portal.helpers'
// After the helpers: they load the app's config, which the mock of next/headers below needs first.
import { deletePerson } from '../src/accounts/deletePerson'
import { MessagesView } from '../src/components/MessagesView'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let adviser: Awaited<ReturnType<typeof staffMember>>
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  adviser = await staffMember(payload, 'adviser')
})
afterAll(() => payload.destroy())
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
type Student = Awaited<ReturnType<typeof students>>[number]
type Shown = { id: string; from: string; senderName: string | null; body: string; unread: boolean }
const mine = async (s: Student, query = '') => (await api('GET', `/messages/mine${query}`, undefined, { cookie: s.cookie })).json as { messages: Shown[]; hasOlder: boolean }
const page = async (searchParams: object = {}, role: 'adviser' | 'admin' = 'adviser') =>
  renderToStaticMarkup(await MessagesView({ payload, user: staff(adviser.id, role), searchParams } as never))

describe('a thread', () => {
  it('goes both ways, stores who answered, and emails say only that there is a message', async () => {
    const [s] = await students(payload, 1)
    expect((await s.post('/messages/send', { body: '  Hello,\nis this open?  ' })).status).toBe(200)
    await settle()
    const toAdviser = mail.find((m) => m.to === adviser.email)!
    expect(toAdviser.subject).toBe('You have a new message')
    mail.length = 0
    expect((await adviser.post('/messages/reply', { student: s.id, body: 'SECRET-ANSWER' })).status).toBe(200)
    await settle()
    expect(mail.map((m) => [m.to, m.subject])).toEqual([[s.email, 'You have a new message']])
    for (const { html } of [toAdviser, mail[0]]) expect(html).not.toMatch(/is this open|SECRET-ANSWER|Test Student, /)
    expect(toAdviser.html).not.toContain(s.email)
    expect((await mine(s)).messages).toMatchObject([
      { from: 'iec', senderName: 'adviser', body: 'SECRET-ANSWER', unread: true },
      { from: 'student', senderName: null, body: 'Hello,\nis this open?', unread: false }, // whether IEC has read it is not told
    ])
    expect(await q('SELECT sender_user_id, sender_account_id FROM messages WHERE student_id = $1 ORDER BY created_at', [s.id])).toEqual([
      { sender_user_id: null, sender_account_id: s.id },
      { sender_user_id: adviser.id, sender_account_id: null },
    ])
  })

  it('five messages in a row send the Advisers one email, and the next one after they were read', async () => {
    const [s] = await students(payload, 1)
    await Promise.all(Array.from({ length: 5 }, () => s.post('/messages/send', { body: 'again' })))
    await settle()
    expect(mail.filter((m) => m.to === adviser.email)).toHaveLength(1)
    await adviser.post('/messages/read', { upTo: (await mine(s)).messages[0].id })
    await s.post('/messages/send', { body: 'one more' })
    await settle()
    expect(mail.filter((m) => m.to === adviser.email)).toHaveLength(2)
  })

  it('a lost email does not silence a thread: while messages wait, one email per clock hour', async () => {
    const [s] = await students(payload, 1)
    const toMe = () => mail.filter((m) => m.to === adviser.email).length
    const write = async () => {
      await s.post('/messages/send', { body: 'x' })
      await settle()
    }
    await write()
    await write()
    expect(toMe()).toBe(1)
    await q(`UPDATE messages SET created_at = date_trunc('hour', now()) - interval '1 millisecond' WHERE student_id = $1`, [s.id]) // an hour goes by
    await write()
    expect(toMe()).toBe(2)
    await write()
    expect(toMe()).toBe(2)
  })

  it('an answer marks what the Adviser had seen, so the next message emails again and one sent meanwhile still waits', async () => {
    const [s, other] = await students(payload, 2)
    const waits = async (who: Student) => (await page()).split('Other conversations')[0].includes(who.email)
    await s.post('/messages/send', { body: 'first' })
    await other.post('/messages/send', { body: 'other' })
    const [first] = (await mine(s)).messages
    const [others] = (await mine(other)).messages
    expect(await page({ student: s.id })).toContain('Mark as read')
    expect(await page({ student: s.id })).toContain(`/admin/collections/consultation-slots?student=${s.id}`)
    expect((await adviser.post('/messages/reply', { student: s.id, body: 'x', upTo: 'x' })).status).toBe(400)
    await adviser.post('/messages/reply', { student: s.id, body: 'wrong thread', upTo: others.id })
    expect([await waits(s), await waits(other)]).toEqual([true, true])
    expect((await adviser.post('/messages/reply', { student: s.id, body: 'answer', upTo: first.id })).status).toBe(200)
    expect([await waits(s), await waits(other)]).toEqual([false, true])
    await settle()
    mail.length = 0
    await s.post('/messages/send', { body: 'second' })
    await settle()
    expect(mail.filter((m) => m.to === adviser.email)).toHaveLength(1)
    await adviser.post('/messages/reply', { student: s.id, body: 'late', upTo: first.id })
    expect(await waits(s)).toBe(true)
    await adviser.post('/messages/reply', { student: s.id, body: 'in time', upTo: (await mine(s)).messages.find((m) => m.body === 'second')!.id })
    expect(await waits(s)).toBe(false)
    expect((await mine(s)).messages.filter((m) => m.from === 'iec').every((m) => m.unread)).toBe(true) // the student's side is untouched
  })

  it('each side marks only what the other wrote, only up to what it has seen, and a student only their own thread', async () => {
    const [s, other] = await students(payload, 2)
    const unread = async () =>
      (await q(`SELECT body FROM messages WHERE student_id = $1 AND read_at IS NULL ORDER BY body`, [s.id])).map((r) => r.body)
    for (const body of ['s1', 's2', 's3']) await s.post('/messages/send', { body })
    for (const body of ['a1', 'a2']) await adviser.post('/messages/reply', { student: s.id, body })
    const ids = Object.fromEntries((await mine(s)).messages.map((m) => [m.body, m.id]))
    await other.post('/messages/read', { upTo: ids.a2 })
    expect(await unread()).toEqual(['a1', 'a2', 's1', 's2', 's3'])
    await s.post('/messages/read', { upTo: ids.a1 })
    expect(await unread()).toEqual(['a2', 's1', 's2', 's3'])
    await adviser.post('/messages/read', { upTo: ids.s2 })
    expect(await unread()).toEqual(['a2', 's3'])
    await s.post('/messages/send', { body: 's4' })
    await adviser.post('/messages/read', { upTo: (await mine(s)).messages[0].id })
    expect(await unread()).toEqual(['a2']) // IEC's own is for the student to read
    expect((await s.post('/messages/read', { upTo: crypto.randomUUID() })).status).toBe(200)
    expect((await s.post('/messages/read', { upTo: 'x' })).status).toBe(400)
  })

  it('refuses empty, too long and odd bodies, and sends no more than 30 an hour', async () => {
    const [s] = await students(payload, 1)
    const bad = ['', '  ', 'x'.repeat(5001), 'a\u0000b', null, undefined, 5, ['a'], { equals: 'a' }]
    for (const body of bad) {
      expect((await s.post('/messages/send', { body })).status, JSON.stringify(body)?.slice(0, 20)).toBe(400)
      expect((await adviser.post('/messages/reply', { student: s.id, body })).status).toBe(400)
    }
    for (let i = 0; i < 30; i++) expect((await s.post('/messages/send', { body: 'x'.repeat(5000) })).status).toBe(200)
    expect((await s.post('/messages/send', { body: 'one more' })).status).toBe(429)
    expect(await q('SELECT 1 FROM messages WHERE student_id = $1', [s.id])).toHaveLength(30)
  })

  it('comes in pages of 50, newest first, with none lost or repeated', async () => {
    const [s, other] = await students(payload, 2)
    await q(`INSERT INTO messages (student_id, sender_account_id, body, created_at) SELECT $1, $1, g::text, now() - (g / 3) * interval '1 minute' FROM generate_series(1, 120) g`, [s.id]) // three at each moment
    const seen: Shown[] = []
    for (let query = ''; ; query = `?before=${seen.at(-1)!.id}`) {
      const { messages, hasOlder } = await mine(s, query)
      seen.push(...messages)
      expect(messages.length).toBe(hasOlder ? 50 : 20)
      if (!hasOlder) break
    }
    expect(new Set(seen.map((m) => m.body)).size).toBe(120)
    await q(`INSERT INTO messages (student_id, sender_account_id, body, created_at) VALUES ($1, $1, 'older', now() - interval '1 year')`, [other.id])
    expect((await mine(other, `?before=${seen[0].id}`)).messages).toEqual([]) // another student's id is like one that does not exist
    expect((await api('GET', '/messages/mine?before=x', undefined, { cookie: s.cookie })).status).toBe(400)
  })

  it('nobody can write to someone who is not a student, or is being deleted', async () => {
    const [s] = await students(payload, 1)
    for (const student of [crypto.randomUUID(), adviser.id]) expect((await adviser.post('/messages/reply', { student, body: 'x' })).status).toBe(404)
    await s.post('/messages/send', { body: 'mine' })
    const c = await payload.db.pool.connect()
    let pending
    try {
      await c.query('BEGIN')
      await c.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [s.id])
      pending = adviser.post('/messages/reply', { student: s.id, body: 'too late' })
      await vi.waitFor(async () => expect(await q(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).toHaveLength(1))
      await c.query('DELETE FROM messages WHERE student_id = $1', [s.id])
      await c.query('DELETE FROM accounts WHERE id = $1', [s.id])
      await c.query('COMMIT')
    } finally {
      c.release()
    }
    expect((await pending).status).toBe(404)
    expect(await q(`SELECT 1 FROM messages WHERE body = 'too late'`)).toEqual([])
  })

  it('goes with the account, and only that one', async () => {
    const [s, other] = await students(payload, 2)
    for (const person of [s, other]) {
      await person.post('/messages/send', { body: 'x' })
      await adviser.post('/messages/reply', { student: person.id, body: 'y' })
    }
    const ids = (await mine(s)).messages.map((m) => m.id)
    expect(ids).toHaveLength(2)
    await deletePerson(payload, s.id)
    expect(await q('SELECT 1 FROM messages WHERE id = ANY($1)', [ids])).toEqual([]) // not just unlinked
    expect((await mine(other)).messages).toHaveLength(2)
  })

  it('the database itself refuses two senders', async () => {
    const [s] = await students(payload, 1)
    await expect(q(`INSERT INTO messages (student_id, sender_user_id, sender_account_id, body) VALUES ($1, $2, $1, 'x')`, [s.id, adviser.id])).rejects.toThrow('messages_one_sender_check')
  })
})

describe('the staff page', () => {
  it('lists unread threads first, the longest waiting on top', async () => {
    const [read, second, first] = await students(payload, 3)
    await q('UPDATE messages SET read_at = now() WHERE read_at IS NULL') // left by the tests above
    await first.post('/messages/send', { body: 'x' })
    await second.post('/messages/send', { body: 'x' })
    await read.post('/messages/send', { body: 'x' })
    await first.post('/messages/send', { body: 'x' }) // writing again does not move you down
    await adviser.post('/messages/read', { upTo: (await mine(read)).messages[0].id })
    const html = await page()
    const at = [first, second, read].map((s) => html.indexOf(s.email))
    expect(at.every((i) => i > 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(html.indexOf('Other conversations')).toBeGreaterThan(at[1])
    expect(html.indexOf('Other conversations')).toBeLessThan(at[2])
    expect(html).toContain(', 2 unread')
    expect(html.split(first.email)).toHaveLength(2) // once, not in both lists
  })

  it('beyond the 200 shown as unread, a waiting thread still says so', async () => {
    const [s] = await students(payload, 1)
    await q('UPDATE messages SET read_at = now() WHERE read_at IS NULL')
    const many = await q(`INSERT INTO accounts (kind, name, email) SELECT 'student', 'Many', 'many-' || g || '-' || gen_random_uuid() || '@test.invalid' FROM generate_series(1, 200) g RETURNING id`)
    const ids = many.map((m) => m.id)
    await q(`INSERT INTO messages (student_id, sender_account_id, body, created_at) SELECT a, a, 'x', now() - interval '1 hour' FROM unnest($1::uuid[]) a`, [ids])
    for (const body of ['x', 'y']) await s.post('/messages/send', { body })
    const others = (await page()).split('Other conversations')[1]
    expect(others).toContain(`${s.email}</a>, 2 unread`)
    await q('DELETE FROM messages WHERE student_id = ANY($1)', [ids])
    await q('DELETE FROM accounts WHERE id = ANY($1)', [ids])
  })

  it('older threads stay within reach', async () => {
    const [quiet, busy] = await students(payload, 2)
    await q('UPDATE messages SET read_at = now() WHERE read_at IS NULL')
    await q(`INSERT INTO messages (student_id, sender_account_id, body, created_at, read_at) VALUES ($1, $1, 'old', now() - interval '3 years', now())`, [quiet.id])
    await q(`INSERT INTO messages (student_id, sender_account_id, body, read_at) SELECT $1, $1, 'x', now() FROM generate_series(1, 500)`, [busy.id])
    // A whole page of one that has newer messages: nothing to list there, and still a way on.
    await q(`INSERT INTO messages (student_id, sender_account_id, body, created_at, read_at) SELECT $1, $1, 'x', now() - interval '2 years', now() FROM generate_series(1, 500)`, [busy.id])
    let html = await page()
    expect(html).not.toContain(quiet.email)
    for (let i = 0; i < 20 && !html.includes(quiet.email); i++) {
      const before = html.match(/\?before=([^"]+)"/)?.[1]
      expect(before, 'a link to older threads').toBeTruthy()
      html = await page({ before: decodeURIComponent(before!) })
    }
    expect(html).toContain(quiet.email)
    expect(html).not.toContain(busy.email) // it has newer messages, so it is on the first page
    await q('DELETE FROM messages WHERE student_id = $1', [busy.id])
  })

  it('a script in a message, or in a name, is plain text', async () => {
    const attack = `<script>alert(1)</script><img src=x onerror=alert(1)>" onclick="x [a](javascript:alert(1))`
    const [s] = await students(payload, 1)
    await q('UPDATE accounts SET name = $2 WHERE id = $1', [s.id, attack])
    await s.post('/messages/send', { body: attack })
    for (const html of [await page(), await page({ student: s.id }), await page({ student: s.id }, 'admin')]) {
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x')
      expect(html).not.toMatch(/<script|<img|" onclick|href="javascript/)
    }
  })

  it('odd addresses show a page, not an error', async () => {
    for (const search of [{ student: crypto.randomUUID() }, { student: "' OR 1=1" }, { student: ['a', 'b'] }, { before: 'x' }, { before: ['x'] }]) expect(await page(search)).toContain('<h')
  })
})
