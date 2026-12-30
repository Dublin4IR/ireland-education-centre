import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PASSWORD, api, fakeMail, newAccount, newEmail, waiting } from './accounts.helpers'
import { applicant, staffBrowser } from './applications.helpers'
import { correct } from './birthDate.helpers'
import { atOnce, hold, within } from './connections.helpers'
import { raw } from './documents.helpers'
import { publish } from './facts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser, SECRET, code } from './http'
import { newRow, openPage, saveOn } from './openedVersion.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

// No request may need a second database connection while it holds one: enough of them at once then wait for each other
// for good, and the whole site with them. Here only one connection is free, so one such request is enough to hang.

let payload: Payload
let mail: ReturnType<typeof fakeMail>
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1') // each call comes from its own address, so the hourly limit stays out of the way
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})

const CALLS = 14 // more than the pool's 10 connections
const FEW = 4 // for calls that hash a password: with one connection they run one after the other
const TIME = 30_000 // of one test, clearing up included

const inTurn = async <T>(n: number, make: (i: number) => Promise<T>) => {
  const all: T[] = []
  for (let i = 0; i < n; i++) all.push(await make(i))
  return all
}
const same = <T>(n: number, call: () => T) => Array.from({ length: n }, () => call)
const finishes = async (calls: Parameters<typeof atOnce>[1], status = 200) =>
  expect(await atOnce(payload, calls, 1)).toEqual({ outcome: 'finishes', answers: { [status]: calls.length }, visitor: 200 })

describe('a visitor asks for reset links', () => {
  const ask = (login: string, email: string) => () => api('POST', `/${login}/forgot-password`, { email })

  it.each(['users', 'accounts'])('%s: unknown addresses', { timeout: TIME }, async (login) => {
    await finishes(Array.from({ length: CALLS }, () => ask(login, newEmail())))
    expect(mail).toEqual([])
  })

  it('users: one staff address, one email', { timeout: TIME }, async () => {
    const { email } = await newStaff(payload, 'editor')
    await finishes(same(CALLS, ask('users', email)))
    expect(mail.map((m) => m.to)).toEqual([email])
  })

  it('users: many staff addresses, one email each', { timeout: TIME }, async () => {
    const emails = (await inTurn(CALLS, () => newStaff(payload, 'editor'))).map((s) => s.email)
    await finishes(emails.map((email) => ask('users', email)))
    expect(mail.map((m) => m.to).sort()).toEqual(emails.sort())
  })

  it.each([{ kind: 'student' }, { kind: 'company', dateOfBirth: null }])('accounts: one confirmed $kind account, one email', { timeout: TIME }, async (who) => {
    const { email } = await newAccount(payload, who)
    await finishes(same(CALLS, ask('accounts', email)))
    expect(mail.map((m) => m.to)).toEqual([email])
  })
})

describe('a student', () => {
  it('saves answers of one application at once, and none is lost', { timeout: TIME }, async () => {
    const s = await applicant(payload)
    const id = await s.start()
    const keys = ['nationality', 'qualification', 'qualificationGrade', 'workExperience', 'studyGaps', 'note']
    await finishes(Array.from({ length: CALLS }, (_, i) => () => s.answer(id, { [keys[i % keys.length]]: 'x' })))
    expect(Object.keys((await s.read(id)).answers).sort()).toEqual([...keys].sort())
  })
})

describe('staff', () => {
  // A real 1 x 1 picture, uploaded by the person who then saves.
  const logo = async (editor: Browser) => {
    const form = new FormData()
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), `${crypto.randomUUID()}.png`)
    form.append('_payload', JSON.stringify({ alt: 'x' }))
    const { status, json } = await raw(editor, 'POST', '/media?depth=0', form)
    expect(status).toBe(201)
    return json.doc.id as string
  }

  it('save a partner with a logo', { timeout: TIME }, async () => {
    const editor = await staffBrowser(payload, 'editor')
    const picture = await logo(editor)
    const rows = await inTurn(CALLS, () => publish(payload, 'partners', { logo: picture }))
    await finishes(rows.map(({ id }) => () => editor.send('PATCH', `/partners/${id}`, { name: `n-${id}` })))
  })

  it('save a course at depth 3', { timeout: TIME }, async () => {
    const editor = await staffBrowser(payload, 'editor')
    const partner = (await publish(payload, 'partners', { logo: await logo(editor) })).id
    const rows = await inTurn(CALLS, (i) => publish(payload, 'courses', { partner, slug: `c-${i}` }))
    await finishes(rows.map(({ id }) => () => editor.send('PATCH', `/courses/${id}?depth=3`, { title: 'New' })))
  })

  it('save intakes, and move courses that have some', { timeout: TIME }, async () => {
    const editor = await staffBrowser(payload, 'editor')
    const rows = await inTurn(CALLS, () => publish(payload, 'offerings'))
    await finishes(rows.map(({ id }) => () => editor.send('PATCH', `/offerings/${id}`, { feeNonEuCents: 5 })))
    const { id: partner } = await publish(payload, 'partners')
    await finishes(rows.map(({ course }) => () => editor.send('PATCH', `/courses/${course}`, { partner })), 400)
  })

  // F3 and F4: the check of the opened version and the lock on a quote happen inside the save's own transaction.
  it('save from an open page: content, a draft, a quote, a company', { timeout: TIME }, async () => {
    const admin = await staffBrowser(payload, 'admin')
    for (const [slug, status] of [['partners', 'published'], ['courses', 'draft'], ['quote-requests', 'published'], ['companies', 'published']] as const) {
      const places = await inTurn(CALLS, () => newRow(payload, slug))
      const opened = await inTurn(CALLS, (i) => openPage(admin, places[i]))
      await finishes(places.map((place, i) => () => saveOn(admin, place, 'New', opened[i], status)))
      await finishes(places.map((place, i) => () => saveOn(admin, place, 'Old page', opened[i], status)), 409)
    }
  })

  it('change staff rows', { timeout: TIME }, async () => {
    const admin = await staffBrowser(payload, 'admin')
    const people = await inTurn(CALLS, () => newStaff(payload, 'editor'))
    await finishes(people.map(({ id }) => () => admin.send('PATCH', `/users/${id}?depth=0`, { name: 'New' })))
  })

  it('change staff rows from an open page, and their own', { timeout: TIME }, async () => {
    const admin = await staffBrowser(payload, 'admin')
    const people = await inTurn(CALLS, () => newStaff(payload, 'editor'))
    const [{ name }] = (await payload.db.pool.query('SELECT name FROM users WHERE id = $1', [people[0].id])).rows
    const page = (email: string) => JSON.stringify([name, email, 'editor', null])
    await finishes(people.map(({ id, email }) => () => admin.send('PATCH', `/users/${id}?depth=0`, { name: 'New', openedVersion: page(email) })))
    await finishes(people.map(({ id, email }) => () => admin.send('PATCH', `/users/${id}?depth=0`, { name: 'Old page', openedVersion: page(email) })), 409)
    const own = await inTurn(FEW, () => staffBrowser(payload, 'editor'))
    await finishes(own.map((who) => () => who.send('PATCH', `/users/${who.id}?depth=0`, { password: 'another-fake-password-2', currentPassword: PASSWORD, openedVersion: page(who.email) })))
  })

  it('create staff rows', { timeout: TIME }, async () => {
    const admin = await staffBrowser(payload, 'admin')
    await finishes(same(FEW, () => admin.send('POST', '/users?depth=0', { name: 'n', role: 'editor', email: newEmail(), password: PASSWORD })), 201)
  })

  it('set up 2-step', { timeout: TIME }, async () => {
    const people = await inTurn(CALLS, async () => {
      const browser = new Browser()
      await browser.login((await newStaff(payload, 'editor')).email)
      return browser
    })
    await finishes(people.map((browser) => () => browser.send('POST', '/setup-totp', { secret: SECRET, token: code() })))
  })

  it('reset 2-step', { timeout: TIME }, async () => {
    const admin = await staffBrowser(payload, 'admin')
    const people = await inTurn(CALLS, () => newStaff(payload, 'editor'))
    await finishes(people.map(({ id }) => () => admin.send('POST', `/users/${id}/reset-2fa`, {})))
  })

  it('correct a date of birth, and are refused', { timeout: TIME }, async () => {
    const admin = await staffBrowser(payload, 'admin')
    const ids = await inTurn(CALLS, async () => (await applicant(payload)).sent())
    waiting.length = 0
    await finishes(ids.map((id) => () => correct(admin, id, '2000-01-31', '2000-01-30')))
    await finishes(ids.map((id) => () => correct(admin, id, '2000-01-31', '2000-01-29')), 409)
    expect(mail).toEqual([])
  })

  it('refresh a session', { timeout: TIME }, async () => {
    const editor = await staffBrowser(payload, 'editor')
    await finishes(same(CALLS, () => editor.send('POST', '/users/refresh-token')))
  })

  it('sign in', { timeout: TIME }, async () => {
    const people = await inTurn(FEW, () => newStaff(payload, 'editor'))
    await finishes(people.map(({ email }) => () => api('POST', '/users/login', { email, password: PASSWORD })))
  })

  it('choose a new password by link', { timeout: TIME }, async () => {
    const people = await inTurn(FEW, () => newStaff(payload, 'editor'))
    await payload.db.pool.query(`UPDATE users SET reset_password_token = 't' || id, reset_password_expiration = now() + interval '1 hour' WHERE id = ANY($1)`, [people.map((p) => p.id)])
    await finishes(people.map(({ id }) => () => api('POST', '/users/reset-password', { token: `t${id}`, password: 'another-password-22' })))
  })

  it('open a document for editing (the edit lock)', { timeout: TIME }, async () => {
    const editor = await staffBrowser(payload, 'editor')
    await finishes(same(CALLS, () => editor.send('POST', '/payload-locked-documents', { globalSlug: 'site-settings', user: { relationTo: 'users', value: editor.id } })), 201)
  })
})

// Not sooner: uploads to a storage that hangs hold every connection for about 20 seconds, and a visitor must still get the
// page after them (E9 in test/integration.imagesStall.test.ts).
it('with every connection taken a request gets an error after about 25 seconds, and the site answers again once one is free', { timeout: 45_000 }, async () => {
  const held = await hold(payload, payload.db.pool.options.max)
  const ask = () => [api('GET', '/courses?limit=1'), api('POST', '/users/reset-password', { token: 'none', password: PASSWORD })] // the second opens a transaction
  let first: ReturnType<typeof ask> = []
  try {
    const start = Date.now()
    first = ask()
    const waited: number[] = []
    const answers = await Promise.all(first.map((answer) => within(answer, 30_000).finally(() => waited.push(Date.now() - start))))
    expect(answers).toEqual([expect.objectContaining({ status: 500 }), expect.objectContaining({ status: 500 })])
    expect(Math.min(...waited), 'milliseconds until the first error').toBeGreaterThan(20_000)
    for (const answer of answers) expect(JSON.stringify(answer)).not.toMatch(/timeout|connect|postgres|select|insert/i)
    held.pop()!.release()
    expect((await Promise.all(ask().map((answer) => within(answer)))).map((answer) => answer !== 'hangs' && answer.status)).toEqual([200, 403])
  } finally {
    for (const client of held) client.release()
    await Promise.all(first)
  }
})
