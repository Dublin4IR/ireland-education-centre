import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { statements } from './connections.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// Budgets in statements sent to the database, BEGIN and COMMIT included, measured on 23 Dec 2026 before `hasTotp` got its own
// read hook. That hook runs once for every staff row read, so one statement more in it is 20 more in the list.
const LIST_OF_20 = 24
const SIGN_IN = 19 // was 15: a sign-in now also counts the try for the person and for the visitor's address, before the password is checked, and Payload's own reset runs at every sign-in

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())

it(`a list of 20 staff takes at most ${LIST_OF_20} statements`, async () => {
  const admin = await staffBrowser(payload, 'admin')
  for (let i = 0; i < 19; i++) await newStaff(payload, 'editor')
  let rows = 0
  const count = await statements(payload, async () => (rows = (await admin.send('GET', '/users?limit=20')).body.docs.length))
  expect(rows).toBe(20)
  expect(count).toBeLessThanOrEqual(LIST_OF_20)
})

it(`a staff sign-in takes at most ${SIGN_IN} statements`, async () => {
  const { email } = await newStaff(payload, 'editor')
  let status = 0
  const count = await statements(payload, async () => (status = (await new Browser().login(email)).status))
  expect(status).toBe(200)
  expect(count).toBeLessThanOrEqual(SIGN_IN)
})
