import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { keepAccountsOutOfAdmin } from '../src/accounts/keepOutOfAdmin'
import { api, newAccount, signIn } from './accounts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

const OWN = 'http://localhost:3000'
// [what, headers the browser sets, does the login count]
const CASES: [string, Record<string, string>, boolean][] = [
  ['our own page', { origin: OWN }, true],
  ['another site', { origin: 'https://evil.test.invalid' }, false],
  ['an address that starts like ours', { origin: `${OWN}.evil.test.invalid` }, false],
  ['a sandboxed frame', { origin: 'null' }, false],
  ['our page, GET without Origin', { origin: '', 'sec-fetch-site': 'same-origin' }, true],
  ['a picture or script on another site', { origin: '', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' }, false],
  ['a link on another site', { origin: '', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, true],
]

it.each(CASES)('student login from %s', async (_, headers, counts) => {
  const { email } = await newAccount(payload)
  const { cookie } = await signIn(email)
  const { json } = await api('GET', '/accounts/me', undefined, { cookie, headers })
  expect(json.user?.email ?? null).toBe(counts ? email : null)
})

it('a write from another site changes nothing', async () => {
  const { email, id } = await newAccount(payload)
  const { cookie } = await signIn(email)
  const patch = (origin: string) => api('PATCH', `/accounts/${id}`, { country: origin }, { cookie, headers: { origin } })
  expect((await patch('https://evil.test.invalid')).status).toBe(403)
  expect((await patch(OWN)).status).toBe(200)
})

it('the admin panel sends students to a page that says who they are, and lets staff and visitors through', async () => {
  const { cookie } = await signIn((await newAccount(payload)).email)
  const open = (c: string) => keepAccountsOutOfAdmin(new Headers({ cookie: c, origin: OWN }))
  await expect(open(cookie)).rejects.toMatchObject({ digest: expect.stringContaining(';/account/staff-only;') })
  await expect(open('')).resolves.toBeUndefined()
  const staff = new Browser()
  await staff.login((await newStaff(payload, 'editor')).email)
  expect(staff.jar.size).toBeGreaterThan(0)
  await expect(open([...staff.jar].map(([k, v]) => `${k}=${v}`).join('; '))).resolves.toBeUndefined()
})
