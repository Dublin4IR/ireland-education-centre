import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { staffBrowser } from './applications.helpers'
import { payloadInstance } from './helpers'
import { Browser, code } from './http'
import { newRow } from './openedVersion.helpers'
import { enter } from './totp.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: () => undefined })) // no emails here

// F6: somebody whose login has ended still has the form open and saves. The browser still sends the old login cookie, the
// server knows the login is over: the words must say so, and what to do. The status codes stay as they are.
let payload: Payload
let rows: { partner: string; quote: string; company: string; media: string }
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  const id = async (slug: 'partners' | 'quote-requests' | 'companies' | 'media') => (await newRow(payload, slug)).id!
  rows = { partner: await id('partners'), quote: await id('quote-requests'), company: await id('companies'), media: await id('media') }
})
afterAll(() => payload.destroy())
afterEach(() => void vi.useRealTimers())

const NOBODY = '00000000-0000-4000-8000-000000000000'
const OLD_403 = 'You are not allowed to perform this action.'
const OLD_401 = 'Unauthorized, you must be logged in to make this request.'
const WORDS = [/login has ended/i, /sign in again/i, /new tab/i, /save/i]
type Save = [label: string, method: string, path: () => string, body: object, status: 401 | 403]
const SAVES: Save[] = [
  ['content', 'PATCH', () => `/partners/${rows.partner}?depth=0`, { name: 'x', _status: 'published' }, 403],
  ['a content draft', 'PATCH', () => `/partners/${rows.partner}?draft=true&depth=0`, { name: 'x', _status: 'draft' }, 403],
  ['new content', 'POST', () => '/partners', { name: 'x' }, 403],
  ['a picture', 'PATCH', () => `/media/${rows.media}`, { alt: 'x' }, 403],
  ['a quote', 'PATCH', () => `/quote-requests/${rows.quote}`, { status: 'won' }, 403],
  ['a company', 'PATCH', () => `/companies/${rows.company}`, { name: 'x' }, 403],
  ['the status of an application', 'PATCH', () => `/applications/${NOBODY}`, { status: 'in_review' }, 403],
  ['site settings', 'POST', () => '/globals/site-settings', { companyName: 'x' }, 403],
  ['retention settings', 'POST', () => '/globals/retention-settings', { signinLogMonths: 20 }, 403],
  ['an answer to a message', 'POST', () => '/messages/reply', { student: NOBODY, body: 'x' }, 401],
  ['a message marked as read', 'POST', () => '/messages/read', { upTo: NOBODY }, 401],
  ...['open', 'book-for', 'cancel-for', 'withdraw', 'reassign'].map((name): Save => [`consultations: ${name}`, 'POST', () => `/consultation-slots/${name}`, { slot: NOBODY }, 401]),
  ['the counts', 'GET', () => '/leads/counts', {}, 403],
  ['privacy: quotes and sign-ups', 'POST', () => '/leads/privacy', { email: 'a@test.invalid', action: 'find' }, 403],
  ['privacy: a person', 'POST', () => '/leads/privacy/person', { email: 'a@test.invalid', action: 'find' }, 403],
  ['an invite from a quote', 'POST', () => '/company-members/invite-from-quote', { quote: NOBODY }, 401],
]
const send = (who: Browser, [, method, path, body]: Save) => who.send(method, path(), method === 'GET' ? undefined : body)
const words = (res: { body: { errors: { message: string }[] } }) => res.body.errors[0].message

// Each way a login ends while a page is open.
const ENDED: [string, () => Promise<Browser>][] = [
  [
    'signed out in another tab or by a new password',
    async () => {
      const who = await staffBrowser(payload, 'admin')
      await payload.db.pool.query('DELETE FROM users_sessions WHERE _parent_id = $1', [who.id])
      return who
    },
  ],
  [
    '2-step login reset by an Admin',
    async () => {
      const [who, boss] = [await staffBrowser(payload, 'editor'), await staffBrowser(payload, 'admin')]
      expect((await boss.send('POST', `/users/${who.id}/reset-2fa`)).status).toBe(200)
      return who
    },
  ],
  [
    'over 2 hours old',
    async () => {
      const who = await staffBrowser(payload, 'admin')
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * 3_600_000 })
      return who
    },
  ],
]

describe.each(ENDED)('a login that is %s', (_how, make) => {
  it('gets the words on every staff save, and the status code of before', async () => {
    const who = await make()
    expect(await who.strategy(), 'the login is over').toBeNull()
    const wrong: string[] = []
    for (const save of SAVES) {
      const res = await send(who, save)
      if (res.status !== save[4]) wrong.push(`${save[0]}: status ${res.status}`)
      const missing = WORDS.filter((w) => !w.test(words(res)))
      if (missing.length) wrong.push(`${save[0]}: ${words(res)}`)
    }
    expect(wrong).toEqual([])
  })
})

it('after signing in again in the same browser the same save goes through', async () => {
  const who = await staffBrowser(payload, 'admin')
  await payload.db.pool.query('DELETE FROM users_sessions WHERE _parent_id = $1', [who.id])
  const save = () => who.send('PATCH', `/quote-requests/${rows.quote}?depth=0`, { companyNote: 'typed before the login ended' })
  expect((await save()).status).toBe(403)
  expect((await who.login(who.email)).status).toBe(200)
  expect((await enter(who, code())).status).toBe(200)
  const done = await save()
  expect(done.status, JSON.stringify(done.body)).toBe(200)
  expect(done.body.doc.companyNote).toBe('typed before the login ended')
})

it('somebody signed in who lacks the right reads the old text', async () => {
  const [adviser, sales, builder] = [await staffBrowser(payload, 'adviser'), await staffBrowser(payload, 'sales'), await staffBrowser(payload, 'builder')]
  const { cookie } = await signedIn(payload)
  const student = new Browser()
  for (const pair of cookie.split('; ')) student.jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1))
  for (const [name, who, labels] of [
    ['Adviser', adviser, ['content', 'a quote', 'site settings', 'privacy: a person']],
    ['Sales', sales, ['content', 'a picture', 'site settings', 'privacy: a person', 'an answer to a message']],
    ['Builder', builder, ['content', 'a quote', 'a company', 'site settings', 'an answer to a message', 'an invite from a quote']],
    ['student', student, ['content', 'a quote', 'site settings', 'the counts', 'privacy: a person', 'an invite from a quote']],
  ] as const)
    for (const label of labels) {
      const res = await send(who, SAVES.find((s) => s[0] === label)!)
      expect([res.status, words(res)], `${name}: ${label}`).toEqual([403, OLD_403])
    }
})

it('half signed in (password given, code not yet) is not told that the login has ended', async () => {
  const who = await staffBrowser(payload, 'admin')
  who.jar.delete('payload-totp')
  const res = await send(who, SAVES[0])
  expect([res.status, words(res)]).toEqual([403, OLD_403])
})

// What a visitor reads may be the old text or the new words, but always the same: whether a row exists does not show.
it('a visitor with no cookie, or a made-up one, learns nothing about what exists', async () => {
  const visitors: [string, string | null][] = [['no cookie', null], ['rubbish', 'x'], ['a token nobody signed', 'eyJhbGciOiJIUzI1NiJ9.eyJpZCI6IjEiLCJjb2xsZWN0aW9uIjoidXNlcnMifQ.AAAA'], ['a script', '<script>alert(1)</script>']]
  for (const [name, cookie] of visitors) {
    const who = new Browser()
    if (cookie) who.jar.set('payload-token', cookie)
    for (const [there, gone] of [
      [`/partners/${rows.partner}`, `/partners/${NOBODY}`],
      [`/quote-requests/${rows.quote}`, `/quote-requests/${NOBODY}`],
      [`/companies/${rows.company}`, `/companies/${NOBODY}`],
      [`/media/${rows.media}`, `/media/${NOBODY}`],
    ]) {
      const answer = await who.send('PATCH', there, {})
      expect(answer.status, name).toBe(403)
      expect(await who.send('PATCH', gone, {}), `${name} ${there}`).toEqual(answer)
      if (/quote|compan/.test(there)) expect(await who.send('GET', gone), `${name} ${there}`).toEqual(await who.send('GET', there))
    }
    for (const save of SAVES) {
      const res = await send(who, save)
      expect(res.status, `${name}: ${save[0]}`).toBe(save[4])
      expect(OLD_401 === words(res) || OLD_403 === words(res) || WORDS.every((w) => w.test(words(res))), `${name}: ${save[0]}: ${words(res)}`).toBe(true)
      expect(JSON.stringify(res.body)).not.toContain('script')
    }
  }
})

it('an ended login changes nothing else: public pages answer, and a wrong password reads as before', async () => {
  const who = await staffBrowser(payload, 'admin')
  await payload.db.pool.query('DELETE FROM users_sessions WHERE _parent_id = $1', [who.id])
  expect((await who.send('GET', `/partners/${rows.partner}`)).status).toBe(200)
  const fresh = await new Browser().login(who.email, 'wrong-password-123')
  expect(await who.login(who.email, 'wrong-password-123')).toEqual(fresh)
  expect(words(fresh)).not.toMatch(/ended/i)
})
