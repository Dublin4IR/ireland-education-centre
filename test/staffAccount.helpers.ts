import config from '@payload-config'
import { handleEndpoints, type Payload } from 'payload'
import { pbkdf2 } from 'node:crypto'
import { inspect, promisify } from 'node:util'
import { expect, vi } from 'vitest'
import { newAccount, newEmail } from './accounts.helpers'
import { newStaff } from './helpers'
import type { Browser } from './http'
import type { Slug } from './signIn.helpers'

// For the tests of staff passwords, emails and 2-step resets (staffAccount, presentPassword). A test file using this starts with:
// vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

export const ROLES = ['admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const
export const NEW = 'another-fake-password-2'
export const OFF = { deactivatedAt: '2001-01-01T00:00:00.000Z' }

export const query = (payload: Payload) => async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
export const stored = async (payload: Payload, id: string, slug: Slug = 'users') =>
  (await query(payload)(`SELECT *, (SELECT count(*)::int FROM ${slug}_sessions s WHERE s._parent_id = u.id) AS sessions FROM ${slug} u WHERE id = $1`, [id]))[0]
// What must not move when a request is refused.
export const identity = async (payload: Payload, id: string, slug: Slug = 'users') => {
  const { hash, salt, email, totp_secret: secret, deactivated_at: off, reset_password_token: link, sessions } = await stored(payload, id, slug)
  return { hash, salt, email, secret, off, link, sessions }
}

// The log of what Admins did to one person. SELECT *: before the column `action` exists it reads as undefined.
export const logged = async (payload: Payload, id: string) =>
  (await query(payload)('SELECT * FROM totp_reset_log WHERE user_id = $1 ORDER BY id', [id])).map((r) => ({ by: r.reset_by as string, action: r.action as string }))
export const actions = async (payload: Payload, id: string) => (await logged(payload, id)).map((r) => r.action).sort()
export const withoutLog = async (payload: Payload, run: () => Promise<unknown>) => {
  await query(payload)('ALTER TABLE totp_reset_log RENAME TO totp_reset_log_gone')
  try {
    await run()
  } finally {
    await query(payload)('ALTER TABLE totp_reset_log_gone RENAME TO totp_reset_log')
  }
}

type Answer = { status: number; body: unknown }
export const refusedOn = (path: string, { status, body }: Answer, label?: string) =>
  expect({ status, body }, label).toMatchObject({ status: 400, body: { errors: [{ data: { errors: [expect.objectContaining({ path })] } }] } })

export const resetLink = (payload: Payload, slug: Slug, email: string) => payload.forgotPassword({ collection: slug, data: { email }, disableEmail: true }) as Promise<string>

// A request whose body is held back. `arrived` ends once the server asks for the body, so after it has seen who is signed in.
export const held = (browser: Browser, method: string, path: string) => {
  const arrived = Promise.withResolvers<void>()
  const body = Promise.withResolvers<string>()
  const stream = new ReadableStream<Uint8Array>(
    {
      pull: async (c) => {
        arrived.resolve()
        c.enqueue(new TextEncoder().encode(await body.promise))
        c.close()
      },
    },
    { highWaterMark: 0 }, // nothing is asked for before somebody reads
  )
  const headers = browser.headers({ 'content-type': 'application/json', 'x-vercel-forwarded-for': browser.address })
  const request = new Request(`http://localhost:3000/api${path}`, { method, headers, body: stream, duplex: 'half' } as RequestInit)
  const answer = browser.visit(() => handleEndpoints({ config, request })).then(async (res) => ({ status: res.status, body: (await res.json().catch(() => null)) as unknown }))
  return { arrived: arrived.promise, send: (data: object) => (body.resolve(JSON.stringify(data)), answer) }
}

export const THIEF = 'the-thiefs-own-password-7'
// The person moves to another address, and somebody else, whose password we know, takes the old one.
export const takeAddress = async (payload: Payload, slug: Slug, { id, email }: { id: string; email: string }) => {
  const moved = newEmail()
  await query(payload)(`UPDATE ${slug} SET email = $1 WHERE id = $2`, [moved, id])
  const thief =
    slug === 'users'
      ? await payload.create({ collection: 'users', data: { name: 'Thief', role: 'editor', email, password: THIEF } })
      : await newAccount(payload, { email, password: THIEF })
  return { moved, thief: String(thief.id) }
}
export const tries = async (payload: Payload, slug: Slug, id: string) => Number((await stored(payload, id, slug)).login_attempts)

// Starts `work` and goes on once it has ended or waits for a row that somebody holds. So a race can be made without knowing
// whether the code under test locks early or notices late.
export const endedOrWaiting = async (payload: Payload, work: Promise<unknown>) => {
  let ended = false
  void work.then(() => (ended = true), () => (ended = true))
  const waits = async () => (await query(payload)(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).length > 0
  await vi.waitUntil(async () => ended || (await waits()), { timeout: 10_000, interval: 20 })
}
// Runs `request`; just before its first write of this whole login row, `meanwhile` starts.
export const atTheWrite = async <T>(payload: Payload, id: string, request: () => Promise<T>, meanwhile: () => Promise<unknown>) => {
  const real = payload.db.updateOne
  let started = false
  const spy = vi.spyOn(payload.db, 'updateOne').mockImplementation(async (write) => {
    if (!started && String(write.id).toLowerCase() === id && 'sessions' in write.data) {
      started = true
      await endedOrWaiting(payload, meanwhile())
    }
    return real.call(payload.db, write)
  })
  try {
    const result = await request()
    expect(started, 'the race did not happen').toBe(true)
    return result
  } finally {
    spy.mockRestore()
  }
}

// Everything the app logs or prints while `run` runs, as one text.
export const printed = async (payload: Payload, run: () => Promise<unknown>) => {
  const lines: string[] = []
  const keep = (...args: unknown[]) => void lines.push(inspect(args, { depth: 12, maxStringLength: null }))
  const spies = [
    ...(['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const).map((m) => vi.spyOn(payload.logger, m).mockImplementation(keep)),
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(keep)),
  ]
  try {
    await run()
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return lines.join('\n')
}
// The tables that hold this text in any row.
export const tablesWith = async (payload: Payload, text: string) => {
  const found: string[] = []
  for (const { tablename: table } of await query(payload)(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)) {
    if ((await query(payload)(`SELECT 1 FROM "${table}" t WHERE position($1 in t::text) > 0 LIMIT 1`, [text])).length) found.push(table as string)
  }
  return found
}

// A staff member with a password nobody else has, so that a search for it finds only theirs.
export const withOwnPassword = async (payload: Payload, role: Parameters<typeof newStaff>[1] = 'editor') => {
  const password = `own-${crypto.randomUUID()}`
  const { id, email } = await payload.create({ collection: 'users', data: { name: role, role, email: newEmail(), password } })
  return { id, email, password, salt: (await stored(payload, id)).salt as string }
}

// Stores this password the way older versions of Payload did: no name of the method in front, other rounds, a longer hash.
export const oldKindOfHash = async (payload: Payload, slug: Slug, id: string, password: string) => {
  const salt = 'ab'.repeat(32)
  const hash = (await promisify(pbkdf2)(password, salt, 25_000, 512, 'sha256')).toString('hex')
  await query(payload)(`UPDATE ${slug} SET hash = $2, salt = $3 WHERE id = $1`, [id, hash, salt])
}
