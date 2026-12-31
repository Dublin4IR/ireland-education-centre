import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { fakeMail, settle, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newCompany, q } from './companies.helpers'
import { statements } from './connections.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { quoteBody } from './leads.helpers'
import { mail as send } from '../src/email/mail'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// Budgets in statements sent to the database, BEGIN and COMMIT included.
const MAIL = 7 // for one email of any kind (the brief of round 5)
const LINKED = 6 // what the quote of a company admin may cost more than a visitor's. Measured on 31 Dec 2026: 6 for a visitor, 10 for the admin

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())

it(`telling a colleague takes at most ${MAIL} statements`, async () => {
  const sent = fakeMail(payload)
  const { id } = await newStaff(payload, 'editor')
  expect(await statements(payload, () => send(payload, 'staffChanged', { id, what: 'password' }))).toBeLessThanOrEqual(MAIL)
  expect(sent).toHaveLength(1)
})

it(`a quote that is linked to the company takes at most ${LINKED} statements more than one of a visitor`, async () => {
  const c = await newCompany(payload, fakeMail(payload), await staffBrowser(payload, 'sales'))
  await q(payload, 'DELETE FROM form_rate')
  const cost = (by: Browser) => statements(payload, async () => expect((await by.send('POST', '/quote-requests/submit', quoteBody())).status).toBe(200))
  await cost(new Browser()) // the first call of all may do more
  const [visitor, admin] = [await cost(new Browser()), await cost(c.admin)]
  await settle()
  expect(await q(payload, 'SELECT count(*)::int AS n FROM quote_requests WHERE company_id = $1', [c.company])).toEqual([{ n: 2 }])
  expect(admin - visitor, `visitor ${visitor}, admin ${admin}`).toBeLessThanOrEqual(LINKED)
})
