import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { fakeMail, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newQuote, q } from './companies.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { newRow, openPage, saveOn, type Place } from './openedVersion.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

// What the tests of the contract leave out, found while building the staff forms (fix round 3, stream F).
let payload: Payload
let admin: Browser
beforeAll(async () => {
  payload = await payloadInstance()
  fakeMail(payload)
  payload.logger.level = 'silent'
  admin = await staffBrowser(payload, 'admin')
})
afterAll(() => payload.destroy())

const words = (body: unknown) => JSON.stringify(body)

it('content whose row moved on without a new version can still be saved from a page opened after that', async () => {
  const place = await newRow(payload, 'partners')
  await q(payload, `UPDATE partners SET updated_at = now() + interval '1 minute' WHERE id = $1`, [place.id])
  const res = await saveOn(admin, place, 'after', await openPage(admin, place))
  expect(res.status, words(res.body)).toBe(200)
})

it('a quote page that was open before "Invite to an account" can still be saved, and keeps the company', async () => {
  const { id } = await newQuote(payload)
  const place: Place = { path: `/quote-requests/${id}`, table: 'quote_requests', field: 'companyNote', id }
  const opened = await openPage(admin, place)
  const invited = await admin.send('POST', '/company-members/invite-from-quote', { quote: id })
  expect(invited.status, words(invited.body)).toBe(200)
  const res = await saveOn(admin, place, 'typed before the invite', opened)
  expect(res.status, words(res.body)).toBe(200)
  expect(await q(payload, 'SELECT company_id, company_note FROM quote_requests WHERE id = $1', [id])).toEqual([{ company_id: invited.body.company, company_note: 'typed before the invite' }])
})

it('a draft with a text that is no date is refused with words, new or existing, and nothing is stored', async () => {
  const place = await newRow(payload, 'partners')
  for (const checkedOn of ['31/02/2027', { typed: '31/02/2027' }, 'tomorrow']) {
    const old = await admin.send('PATCH', `${place.path}?draft=true&depth=0`, { checkedOn, _status: 'draft' })
    expect([old.status, words(old.body)], words(checkedOn)).toEqual([400, expect.stringContaining('25 Jun 2027')])
    const made = await admin.send('POST', '/partners?draft=true&depth=0', { name: 'No such day', checkedOn, _status: 'draft' })
    expect([made.status, words(made.body)], words(checkedOn)).toEqual([400, expect.stringContaining('25 Jun 2027')])
  }
  expect(await q(payload, `SELECT 1 FROM _partners_v WHERE version_name = 'No such day'`)).toEqual([])
})

// A browser drops the login cookie by itself after 2 hours. The page the save comes from is then all there is to go by.
it('without any cookie, the page a save comes from decides the words, and only the words', async () => {
  const { path } = await newRow(payload, 'partners')
  const save = async (referer?: string, cookie?: string) => {
    const who = new Browser()
    if (cookie) who.jar.set('payload-token', cookie)
    const res = await who.fetch('PATCH', `${path}?depth=0`, JSON.stringify({ name: 'x' }), referer ? { referer } : {})
    return [res.status, (await res.json()).errors[0].message]
  }
  const OLD = [403, 'You are not allowed to perform this action.']
  const ENDED = [403, expect.stringContaining('login has ended')]
  expect(await save('http://localhost:3000/admin/collections/partners/1')).toEqual(ENDED)
  for (const referer of [undefined, 'http://localhost:3000/account', 'http://localhost:3000/administration', 'not an address']) expect(await save(referer), referer).toEqual(OLD)
  const student = (await signedIn(payload)).cookie.match(/payload-token=([^;]+)/)![1]
  await q(payload, 'DELETE FROM accounts_sessions')
  for (const cookie of ['x', 'a.b.c', `a.${Buffer.from('null').toString('base64url')}.c`, student]) expect(await save(undefined, cookie), cookie).toEqual(OLD)
})

it('a body that is no object of fields is an ordinary answer, never a 500', async () => {
  for (const slug of ['partners', 'quote-requests', 'companies'] as const) {
    const { path } = await newRow(payload, slug)
    for (const body of ['null', '[]', '"text"', '5', '{"openedVersion":{"a":[]}}']) expect((await admin.fetch('PATCH', `${path}?depth=0`, body)).status, `${slug} ${body}`).toBeLessThan(500)
  }
})
